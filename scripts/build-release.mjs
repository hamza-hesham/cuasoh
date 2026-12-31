import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "release-dist");
const ENTRY = path.join(ROOT, "src", "index.tsx");

const ALL_TARGETS = [
    { id: "linux-x64", bunTarget: "bun-linux-x64", binary: "cuasoh", format: "tar.gz" },
    { id: "linux-arm64", bunTarget: "bun-linux-arm64", binary: "cuasoh", format: "tar.gz" },
    { id: "darwin-arm64", bunTarget: "bun-darwin-arm64", binary: "cuasoh", format: "tar.gz" },
    { id: "darwin-x64", bunTarget: "bun-darwin-x64", binary: "cuasoh", format: "tar.gz" },
    { id: "windows-x64", bunTarget: "bun-windows-x64", binary: "cuasoh.exe", format: "zip" },
];

function readVersions() {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8"));
    const defaultsSrc = fs.readFileSync(path.join(ROOT, "src", "constants", "defaults.ts"), "utf-8");
    const match = defaultsSrc.match(/export const APP_VERSION\s*=\s*["']([^"']+)["']/);
    if (!match) {
        throw new Error("Could not find APP_VERSION in src/constants/defaults.ts");
    }
    return { pkgVersion: pkg.version, appVersion: match[1] };
}

function sha256File(filePath) {
    const hash = createHash("sha256");
    hash.update(fs.readFileSync(filePath));
    return hash.digest("hex");
}

function parseTargetFilter(argv) {
    const idx = argv.indexOf("--target");
    if (idx === -1) return ALL_TARGETS;
    const requested = argv[idx + 1];
    const found = ALL_TARGETS.filter((t) => t.id === requested);
    if (found.length === 0) {
        const valid = ALL_TARGETS.map((t) => t.id).join(", ");
        throw new Error(`Unknown target "${requested}". Valid targets: ${valid}`);
    }
    return found;
}

function packageArchive(stageDir, binaryName, archivePath, format) {
    if (format === "tar.gz") {
        execFileSync("tar", ["-czf", archivePath, "-C", stageDir, binaryName], { stdio: "inherit" });
        return;
    }
    try {
        execFileSync("zip", ["-j", "-q", archivePath, path.join(stageDir, binaryName)], { stdio: "inherit" });
    } catch {
        execFileSync(
            "python3",
            [
                "-c",
                "import sys, zipfile; z=zipfile.ZipFile(sys.argv[1],'w',zipfile.ZIP_DEFLATED); z.write(sys.argv[2],sys.argv[3]); z.close()",
                archivePath,
                path.join(stageDir, binaryName),
                binaryName,
            ],
            { stdio: "inherit" },
        );
    }
}

function main() {
    const { pkgVersion, appVersion } = readVersions();
    if (pkgVersion !== appVersion) {
        throw new Error(`Version mismatch: package.json=${pkgVersion}, APP_VERSION=${appVersion}`);
    }

    const releaseTag = process.env.RELEASE_TAG?.trim();
    if (releaseTag && /^v\d/.test(releaseTag) && releaseTag !== `v${pkgVersion}`) {
        throw new Error(`Tag mismatch: RELEASE_TAG=${releaseTag}, expected v${pkgVersion}`);
    }

    const targets = parseTargetFilter(process.argv.slice(2));
    const tag = releaseTag && /^v\d/.test(releaseTag) ? releaseTag : `v${pkgVersion}`;

    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    fs.mkdirSync(OUT_DIR, { recursive: true });

    const stageRoot = path.join(OUT_DIR, ".stage");
    const checksumLines = [];
    const manifestTargets = {};

    try {
        // Ink statically imports react-devtools-core inside an optional DEV-only dynamic import.
        // Bun hoists that module into compiled binaries, so stub it out cleanly at bundle time.
        fs.mkdirSync(stageRoot, { recursive: true });
        const devtoolsStubPath = path.join(stageRoot, "react-devtools-core-stub.js");
        fs.writeFileSync(devtoolsStubPath, "export default { initialize() {}, connectToDevTools() {} };\n", "utf-8");

        const bunCompileScript = [
            "const [entry, target, outfile, stub] = process.argv.slice(1);",
            "const result = await Bun.build({",
            "  entrypoints: [entry],",
            "  compile: { target, outfile },",
            "  plugins: [{",
            "    name: 'stub-react-devtools-core',",
            "    setup(build) {",
            "      build.onResolve({ filter: /^react-devtools-core$/ }, () => ({ path: stub }));",
            "    },",
            "  }],",
            "});",
            "if (!result.success) {",
            "  for (const log of result.logs) console.error(log);",
            "  process.exit(1);",
            "}",
        ].join("\n");

        for (const target of targets) {
            const stageDir = path.join(stageRoot, target.id);
            fs.mkdirSync(stageDir, { recursive: true });

            const binaryPath = path.join(stageDir, target.binary);
            console.log(`Building ${target.id} (${target.bunTarget})...`);
            execFileSync(
                "bun",
                ["-e", bunCompileScript, ENTRY, target.bunTarget, binaryPath, devtoolsStubPath],
                { stdio: "inherit" },
            );

            if (target.format === "tar.gz") {
                fs.chmodSync(binaryPath, 0o755);
            }

            const archiveName = `cuasoh-${target.id}.${target.format}`;
            const archivePath = path.join(OUT_DIR, archiveName);
            packageArchive(stageDir, target.binary, archivePath, target.format);

            const sha256 = sha256File(archivePath);
            const { size } = fs.statSync(archivePath);
            checksumLines.push(`${sha256}  ${archiveName}`);
            manifestTargets[target.id] = { archive: archiveName, sha256, size };
            console.log(`  -> ${archiveName} (${(size / 1024 / 1024).toFixed(1)} MiB) ${sha256.slice(0, 12)}...`);
        }
    } finally {
        fs.rmSync(stageRoot, { recursive: true, force: true });
    }

    // Ship installer scripts alongside release archives so releases/latest/download/install.{sh,ps1}
    // always match the released archive layout instead of HEAD on master.
    for (const script of ["install.sh", "install.ps1"]) {
        const src = path.join(ROOT, "scripts", script);
        const dest = path.join(OUT_DIR, script);
        fs.copyFileSync(src, dest);
        if (script.endsWith(".sh")) {
            fs.chmodSync(dest, 0o755);
        }
        checksumLines.push(`${sha256File(dest)}  ${script}`);
    }

    fs.writeFileSync(path.join(OUT_DIR, "SHA256SUMS.txt"), `${checksumLines.join("\n")}\n`, "utf-8");

    const latest = {
        version: pkgVersion,
        tag,
        prerelease: /-(alpha|beta|rc)/.test(tag),
        targets: manifestTargets,
    };
    fs.writeFileSync(path.join(OUT_DIR, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`, "utf-8");

    console.log(`Release artifacts written to ${OUT_DIR}`);
}

main();

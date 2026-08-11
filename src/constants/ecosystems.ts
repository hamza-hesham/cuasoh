export type EcosystemMarker = readonly [marker: string, ecosystem: string, tool: string];
export type ManifestFallback = readonly [marker: string, label: string];

export const ECOSYSTEM_MARKERS: EcosystemMarker[] = [
    ["pnpm-lock.yaml", "Node/JS", "pnpm"],
    ["yarn.lock", "Node/JS", "yarn"],
    ["bun.lockb", "Node/JS", "bun"],
    ["package-lock.json", "Node/JS", "npm"],
    ["poetry.lock", "Python", "poetry"],
    ["uv.lock", "Python", "uv"],
    ["Pipfile.lock", "Python", "pipenv"],
    ["Cargo.lock", "Rust", "cargo"],
    ["go.sum", "Go", "go mod"],
    ["Gemfile.lock", "Ruby", "bundler"],
    ["composer.lock", "PHP", "composer"],
    ["pom.xml", "Java", "maven"],
    ["build.gradle", "Java/Kotlin", "gradle"],
];

export const MANIFEST_FALLBACKS: ManifestFallback[] = [
    ["package.json", "Node/JS — no lockfile, verify which package manager before installing anything"],
    ["pyproject.toml", "Python — check pyproject.toml for the tool in use (poetry/uv/pdm/hatch)"],
    ["requirements.txt", "Python (pip)"],
    ["go.mod", "Go modules"],
    ["Gemfile", "Ruby — no lockfile, likely bundler"],
    ["composer.json", "PHP — no lockfile, likely composer"],
];
# Cuasoh

> The coding harness built to get the most out of open-weight models.

![Cuasoh demo](assets/demo.gif)

Works out of the box with any OpenAI-compatible API, from OpenRouter, DeepSeek, and Groq to self-hosted vLLM, llama.cpp, and Ollama.

## Install

Standalone compiled binaries with zero runtime dependencies (SHA-256 verified, no `sudo` required):

**macOS & Linux** (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`):

```bash
curl -fsSL https://github.com/hamza-hesham/cuasoh/releases/latest/download/install.sh | sh
```

**Windows** (`windows-x64`, PowerShell):

```powershell
irm https://github.com/hamza-hesham/cuasoh/releases/latest/download/install.ps1 | iex
```

Then run `cuasoh`. First launch walks you through connecting any OpenAI-compatible endpoint, hosted provider, or local server and choosing a default model (re-run anytime with `--setup`; pass `--session <id>` to resume a session). Set `CUASOH_INSTALL_DIR` or `CUASOH_VERSION` to customize the install path or pin a release.

<details>
<summary>Install from source (requires Node.js &gt;= 20)</summary>

```bash
git clone https://github.com/hamza-hesham/cuasoh.git
cd cuasoh
npm install && npm run build
npm link
cuasoh
```

</details>

## Benchmarks

Self-run with [Harbor](https://github.com/harbor-framework/harbor) on **`Qwen4-35B-A3B` (`effort=high`)** across a locked 25-task **Terminal-Bench 2.1** subset we selected (`tb21-25`, `k=3`, 74 scored trials — `chess-best-move` ran `k=2`), compared against published scores from the [HF Harness Leaderboard](https://huggingface.co/spaces/harness-hub/harness-leaderboard) (`release 0.1.24`, `Qwen/Qwen4-35B-A3B-FP8`, `effort=high`, 29 harnesses). Our runs used different inference providers than the leaderboard; within standard error, Cuasoh ties the top harnesses while using fewer median tokens (`268k`) than the harnesses shown below:

| Harness | Pass rate | SE | Med. tokens | Med. calls | Cost/trial | Cost/pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **cuasoh** *(self-run)* | **74.7%** | ±6.5% | **268k** | 20 | $0.0136\* | $0.0179\* |
| codex | 73.3% | ±5.4% | 337k | 19 | $0.0060 | $0.0081 |
| copilot-cli | 72.0% | ±6.9% | 444k | 18 | $0.0065 | $0.0090 |
| cline | 70.7% | ±7.3% | 543k | 24 | $0.0072 | $0.0102 |
| openhands-sdk | 68.0% | ±5.9% | 499k | 24 | $0.0065 | $0.0096 |
| claude-code | 56.0% | ±9.0% | 815k | 18 | $0.0102 | $0.0182 |

> \*Headless runs don't emit `cost_usd`, so costs are estimated using the HF leaderboard's `Qwen/Qwen4-35B-A3B-FP8` token rates ($0.018743/M uncached input, $0.003749/M cached input, $0.062476/M output). `Cost/pass` is total spend ÷ solved tasks. Median cost is $0.0025/trial (vs. $0.0023 for `codex`); a handful of long-tail runs, higher output tokens, and lower prompt-cache hit rates (92.5% vs. 95.7%–97.5%) pull up the mean.

<details>
<summary>Locked 25-task subset (<code>tb21-25</code>)</summary>

`cancel-async-tasks`, `chess-best-move`, `cobol-modernization`, `configure-git-webserver`, `db-wal-recovery`, `dna-assembly`, `feal-linear-cryptanalysis`, `gcode-to-text`, `git-multibranch`, `large-scale-text-editing`, `largest-eigenval`, `llm-inference-batching-scheduler`, `mailman`, `mteb-retrieve`, `nginx-request-logging`, `openssl-selfsigned-cert`, `overfull-hbox`, `password-recovery`, `protein-assembly`, `pypi-server`, `pytorch-model-cli`, `pytorch-model-recovery`, `query-optimize`, `sparql-university`, `sqlite-db-truncate`

</details>

## Controls

| Key | Action |
| --- | --- |
| `Tab` | Switch Plan ↔ Build |
| `Shift+Tab` | Cycle reasoning effort |
| `Ctrl+Y` / `Ctrl+B` | Toggle Auto Mode / Skip Permissions |
| `Ctrl+T` / `Ctrl+A` / `Ctrl+S` | Open Tasks / Sub-agents / Shells |
| `Ctrl+O` | Expand tool details |
| `Esc` / `Ctrl+C` ×2 | Abort / exit |

Type `/` for slash commands (`/model`, `/providers`, `/effort`, `/sessions`, `/stats`, `/settings`, `/dirs`, `/systemone`, `/compact`, `/clear`).

## Headless & evals

Programmatic, zero-React `HeadlessRunner` (`src/headless/index.ts`) and CLI for CI, scripting, and benchmark harnesses:

```bash
cuasoh -p "Summarize src/core/agentLoop.ts" --plan
echo "Fix failing unit tests" | cuasoh --headless --json
cuasoh --headless --stream-json --max-steps 20 "Audit error handling"
```

Headless mode defaults to Build + Auto with `--reject-all` for confirmations (pass `--plan` for read-only, `--approve-all` or `--skip-permissions` for unattended runs). Run `cuasoh --headless --help` for all flags.

## Configuration

Everything lives in `~/.cuasoh/` (`core/config.json` is written `0o600`):

- **Instructions:** `~/.cuasoh/core/CUASOH.md` or `<project>/CUASOH.md` *(falls back to `CLAUDE.md` and `AGENTS.md`)*.
- **Skills:** `~/.cuasoh/core/skills/<name>/SKILL.md` or `<project>/.cuasoh/skills/<name>/SKILL.md`.
- **Endpoints & keys:** `--setup` and `/providers` auto-detect `OPENAI_API_KEY` (+ `OPENAI_BASE_URL`), `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `GROQ_API_KEY`, `AI_GATEWAY_API_KEY`, `OLLAMA_HOST`, or `<NAME>_API_KEY` and save them to `core/config.json` *(at runtime, `OPENAI_API_KEY` / `OPENAI_BASE_URL` fall back for the built-in OpenAI provider, and `OLLAMA_API_KEY` for Ollama)*.
- **Overrides:** `CUASOH_THEME=dark|light`, `CUASOH_USER_SKILLS_DIR`, `CUASOH_DISABLE_USAGE=1`, `SYSTEM_ONE_MODEL` (and `SYSTEM_ONE_*` thresholds).

## Development

```bash
npm run dev                        # run TUI via tsx
npm run typecheck                  # tsc --noEmit
npm test                           # vitest (pass -- --no-file-parallelism for sequential runs)
npm run build                      # compile to dist/
node scripts/build-release.mjs     # compile standalone binaries via Bun (optional: --target <id>)
```

## License

[MIT](LICENSE)

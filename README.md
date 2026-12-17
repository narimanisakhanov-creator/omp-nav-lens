# <img src="assets/logo.svg" alt="" width="32" height="32"> OMP Nav Lens

[Русский](README.ru.md) · [Demo](#demo) · Independent, unofficial extension for Oh My Pi. Not affiliated with OMP or Orca. The command UI is in Russian.

[![Nav Lens: a magnifier highlights a repeated line of code](assets/banner.svg)](#demo)

Nav Lens measures code navigation locally. It starts in **observe**: no tool blocking, extra model instructions or history changes. A manually selected **assist** can replace a later, complete duplicate code search with a short marker in the outgoing context. It does not prevent the search itself. It cannot certify task quality or cash savings.

## Demo

Two searches for `lookUpPrice` with a two-line read in between returned identical results. Nav Lens found **one exact duplicate**: 1,294 bytes could be folded. In `observe`, it folded **0 bytes**.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/report.png">
  <source media="(prefers-reduced-motion: no-preference)" srcset="assets/demo.gif">
  <img src="assets/report.png" alt="Nav Lens report: 3 successful calls, 2,828 bytes of tool text, 1 exact duplicate, no folds." width="100%">
</picture>

[Static report (PNG)](assets/report.png) · [Event replay (GIF)](assets/demo.gif)

Source: Nav Lens 0.2.1 on OMP 19.6.1, in an isolated profile. An in-process script ran `grep → read → grep` on the [synthetic `prices.ts` fixture](test/lifecycle.test.js#L7) using real OMP tools, with no model requests. The GIF replays recorded OMP RPC tool events and `/nav-lens status` and `/nav-lens report` notifications, slowed for readability. It is not a screen recording. The PNG shows the complete, unchanged report text.

## Install on Windows

Download `omp-nav-lens-0.2.1.tgz` and `SHA256SUMS` from [GitHub Releases](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/tag/v0.2.1). In PowerShell, compare `Get-FileHash .\omp-nav-lens-0.2.1.tgz -Algorithm SHA256` with the matching line in `SHA256SUMS` before extracting. For tests and development use `omp-nav-lens-0.2.1-source.zip` from the same release.

Use standalone OMP 19.6.0 or 19.6.1. No third-party dependencies, web server, scheduler or account required. For a one-off trial, run `omp -e .` from a reviewed source directory **before** linking. For a package, extract the `.tgz` into an empty permanent directory with `tar -xzf omp-nav-lens-0.2.1.tgz`, then enter `package`. For a source ZIP, enter the extracted project root. Check that `package.json` and `src/index.js` are present.

1. Run `omp --version` and `omp plugin list`. Check `/nav-lens` is not already registered. Verify the actual destination `~/.omp/plugins/node_modules/omp-nav-lens` in the active profile is absent, including broken links: `plugin list` alone cannot detect an orphan. **Link replaces existing targets.** Do not link two copies or use `-e` after linking.
2. In that directory run `omp plugin link .`. This is a per-user link (a junction on Windows), not a copy. Do not edit the installed directory in place.
3. Open a new OMP terminal, including in Orca. Run `/nav-lens health` and `/nav-lens`. Expect `19.6.0` or `19.6.1`, working monitoring and `observe`. Nothing has to stay running between sessions. A host launched with `--no-extensions` or `--no-tools` will not discover the link. ACP clients may not surface `notify`; use OMP's terminal for commands.
4. Disable with `omp plugin disable omp-nav-lens`; re-enable with `omp plugin enable omp-nav-lens`. Verify in a **fresh process**. Unlink with `omp plugin uninstall omp-nav-lens`. This does not request deletion of local measurements. Only remove the data directory separately after preserving anything needed. Do not replace a shared plugin lockfile to roll back one plugin.

## Commands

| `/nav-lens` argument | Result |
|---|---|
| none / `status` | Current binding, last projection and weekly decision |
| `today`, `week`, `report` | Current UTC day, Monday-to-date or all retained data |
| `health` / `doctor` | Host check, storage, overhead, decision or error code |
| `export` | Replace the local, aggregate-only `export.json`; no upload |
| `observe`, `assist`, `off` | Passive, opt-in folding or pause in this binding |
| `reset`, `help` | Clear live counters only or show help |

`off` is not a global preference: subagent factories are independent. Set `NAV_LENS_DISABLED=1` before launching OMP to prevent all Nav Lens storage and processing in that process and inheriting children, or disable the plugin. `NAV_LENS_RETENTION_DAYS` accepts 1–365, default 30. Use the same retention across processes sharing the home; a shorter window prunes earlier. The store is **per OS home**, not per OMP profile.

## What runs automatically

`tool_result` observes completed executions, not proposed or blocked calls. Direct calls and executed mounted commands count as operations; a bash wrapper counts once too. Nested Eval calls are separate and do not inflate text bytes. Direct UTF-8 bytes exclude media. A mounted LSP action can fail even with shell exit 0. Active LSP tools, empty navigation and visible server failures are different signals. No LSP call is not a violation. Source-shaped paths and noisy searches are heuristics. Neither model IDs nor names of unknown tools are stored. Repeat fingerprints are limited to 256 recent successful read/grep queries in memory. A repeated range is not necessarily waste.

`message_end` provides an assistant timestamp to scope call IDs that providers may reuse. Results are attributed to main or sub bindings; advisor is excluded. No history is imported. A bounded in-memory ledger and a durable event key reject duplicates. A `context` pass recomputes eligibility from the current messages and counts each newly observed candidate once, not once per resend. Ambiguous/missing identifiers can undercount; there is no universal exactly-once ID in OMP. Session transitions reset the live view, compaction clears the snapshot, and `/clear` and `reset` preserve the mode. No custom entries are appended to OMP history.

SQLite is provided by the runtime, with transactional updates across processes and a 32 MiB database cap. No remote collector. Under `~/.omp-nav-lens/`: `nav-lens.sqlite`, `daily-YYYY-MM-DD.json`, `weekly-YYYY-MM-DD.json` (Monday), optional `export.json` and bounded `health.json` for faults. Do not share the DB. Reports are updated for data-bearing periods when batches flush (one-shot delay, batch threshold, agent end, command, shutdown). A fresh session checks for pending work, including after sleep. Idle days trigger no timer, report or charge. A forced exit can lose unflushed work; shutdown has a two-second host budget. Storage failures stop optimization, may drop measurements and remain visible in health. Keep a damaged store intact for private diagnosis. See [SECURITY.md](SECURITY.md).

## Safety and the decision rule

No model hints. No Read rewriting: OMP already owns cache-aware `compaction.supersedeReads`, stale-result pruning and Spotlight. No changes to code edits, MCP, LSP, approvals, model routing or cache warming. A projection only considers the same search options and byte-identical single text block, 768–16,384 UTF-8 bytes, positive complete code matches. It rejects ambiguous batches, truncation, changed tags, errors and non-code. A non-read-only batch or non-dialog boundary breaks the chain. Only new, observed main calls are eligible on the **openai-completions** API with a verified host version. This is not a guarantee about every endpoint's later transport transformations. The original tool response remains available to OMP. Switching mode may invalidate a cached prefix.

On startup the standalone binary is checked with `--version`; unknown builds are observation-only. This is a compatibility gate, not a future-version integration test. Storage or extension failures, excessive handler time or an increased error share veto assist and revert manual optimization. Weekly screening requires 30 main sessions with code, 1,000 code observations, 100 eligible repeats and ≥2% potential net text bytes. After 100 handler samples the mean must stay ≤1 ms and at most 1% may exceed 5 ms. Error share must not rise once each mode has ≥100 operations. These are conservative screening thresholds, not a causal model. Promotion also needs ≥2% positive full-scenario token effect, zero false folds, no information loss and independently verified non-inferior task quality. Those labels are unavailable in telemetry: **no automatic promotion**. No self-update or scheduled generation.

The version probe checks the installed standalone executable once per process, not a loaded module retained during an update. Restart OMP after updating. A new UTC date without a fresh weekly snapshot conservatively returns manual assist to observe. Only main-agent operations enter the mode error comparison. A pending batch is retried at the next flush, not by polling. The queue holds at most 1,024 entries; long outages can lose measurements. If one JSON report cannot be published, available database aggregates remain readable. Preserve the affected file for diagnosis. SQLite WAL and shared-memory files are additional to the database size; the best-effort 32-entry fault journal can lose simultaneous updates.

## Reproduce the evidence from source

Use Node.js 26 and OMP in PATH. `npm test` covers domain, concurrency and failure cases. `npm run proof` uses fresh real OMP processes and an isolated, scripted loopback HTTP provider. To include preinstalled TypeScript and Python language servers in PowerShell, set `$env:NAV_LENS_TYPESCRIPT='1'` and `$env:NAV_LENS_PYTHON='1'` for the process. `npm run bench` compares provider input and runs a separate synthetic overhead probe. No actual user history is used in tests.

Compare the complete sequence, including unchanged and negative scenarios. Serialized dialogue from the first user message is not provider billing: the system prefix, schemas, provider-specific framing and actual cache credits differ. Offline counts use `omp toks`; do not convert UTF-8 bytes to tokens or money. A common prefix is only a cache proxy. Handler samples are not end-to-end agent latency; process RSS and heap deltas include the runtime and GC. `savedBytes` is net of markers at the context hook, once per unique fold, **not** a server receipt. The scripted answer cannot prove that a model would make fewer calls or solve a task correctly.

## License

[MIT](LICENSE). See [Contributing](https://github.com/narimanisakhanov-creator/omp-nav-lens/blob/main/CONTRIBUTING.md) for development and release checks. Releases are distributed via GitHub, not the npm registry.

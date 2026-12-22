# <img src="assets/logo.svg" alt="" width="32" height="32"> OMP Nav Lens

[![HOL Guard](https://hol.org/api/registry/badges/plugin?slug=narimanisakhanov-creator%2Fomp-nav-lens&metric=release&format=svg)](https://hol.org/registry/plugins/narimanisakhanov-creator%2Fomp-nav-lens?utm_source=hol_marketplace&utm_medium=plugins_badge&utm_campaign=plugins&utm_content=narimanisakhanov-creator%2Fomp-nav-lens&ref=plugin-author-6fdb66d7)

[Русский](README.ru.md) · [Install on Windows](#install-on-windows) · [Demo](#demo) · [Commands](#commands) · Independent extension for Oh My Pi. Not affiliated with OMP or Orca.

[![Nav Lens: a magnifier highlights a repeated line of code](assets/banner.svg)](#demo)

**Did OMP send the same search result twice?** Run `/nav-lens report` after navigating code. See successful calls, errors, exact `grep` duplicates and the difference between bytes you *could* fold and bytes you *did* fold. Measurements stay local.

**First run (0.5.1):** [install one copy](#install-on-windows), restart OMP, then enter `/nav-lens en` and `/nav-lens health`. Expect **`observe` · Monitoring: active**. No earlier history is imported. A fresh report can be empty.

`observe` never changes the model input. Opt-in `assist` replaces only a later eligible duplicate with a short marker in outgoing context. Both searches still run. OMP keeps the full history. Neither mode sends hints. For one task with next-step advice, opt into `adaptive` below.

## Demo

These are historical examples. Since 0.4.0 the marker includes the query and scope, and stricter checks can keep both results in full. Use `npm run paired` to measure the current build.

**A real code question: when does `assist` revert to `observe`?** In two separate OMP 19.7.1 profiles we searched for `mode` in [Nav Lens's own controller](https://github.com/narimanisakhanov-creator/omp-nav-lens/blob/14b99a39f55c35184bc870a7494a51197c16eecb/src/controller.js), read the policy and controller lines 190–211, then repeated the search to review the transitions. The complete result had 23 matches and occupied 1,759 bytes. A 68-byte marker leaves 1,691 bytes of potential reduction.

| Mode | Successful calls | Direct text | Exact duplicates | Could fold | Folded |
|---|---:|---:|---:|---:|---:|
| `observe` | 4 | 5,624 B | 1 | 1,691 B | 0 B |
| `assist` | 4 | 5,624 B | 1 | 1,691 B | 1,691 B |

Controlled replay with Nav Lens 0.3.0 and actual OMP tools on public Git source, a scripted loopback provider and no live model or private history. The repeated query was deliberate; this measures neither the natural frequency of duplicates nor billing.

**The animation below is a separate synthetic example.** Two searches for `lookUpPrice` with a two-line read between them yielded one duplicate: 1,294 bytes could be folded, 0 were folded.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="assets/report.png">
  <source media="(prefers-reduced-motion: no-preference)" srcset="assets/demo.gif">
  <img src="assets/report.png" alt="Nav Lens report: 3 successful calls, 2,828 bytes of tool text, 1 exact duplicate, no folds." width="100%">
</picture>

[Static report (PNG)](assets/report.png) · [Event replay (GIF)](assets/demo.gif)

Source: Nav Lens 0.2.1 on OMP 19.6.1, in an isolated profile. An in-process script ran `grep → read → grep` on the [synthetic `prices.ts` fixture](test/lifecycle.test.js#L7) using real OMP tools, with no model requests. The GIF replays recorded OMP RPC tool events and `/nav-lens status` and `/nav-lens report` notifications, slowed for readability. It is not a screen recording. The PNG shows the complete, unchanged report text.

## Install on Windows

**Choose one route.** Check `omp --version`, `omp plugin list` and the command list first. Never combine Marketplace, `plugin link` and `-e`. Nav Lens 0.5.1 supports `adaptive` on standalone OMP **19.8.9 and 19.8.8** on Windows. `assist` supports 19.6.0, 19.6.1, 19.7.1, 19.8.6, 19.8.8 and 19.8.9. Unknown builds cannot enable either mode. No third-party runtime dependencies, web server or separate account required.

### Manual install or update

Download the `.tgz` and `SHA256SUMS` from the **same** [GitHub release](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest). Substitute the downloaded filename below:

```powershell
Get-FileHash .\omp-nav-lens-0.5.1.tgz -Algorithm SHA256
```

Compare the hash against the matching line in `SHA256SUMS` **before** extracting. In an empty permanent directory run `tar -xzf omp-nav-lens-0.5.1.tgz`, then enter `package`. For development, verify the `-source.zip` instead and open its extracted root. Check that `package.json` and `src/index.js` exist. For a one-off trial run `omp -e .` there **before** linking.

1. Run `omp --version` and `omp plugin list`. Check `/nav-lens` is not already registered. Verify the actual destination `~/.omp/plugins/node_modules/omp-nav-lens` in the active profile is absent, including broken links: `plugin list` alone cannot detect an orphan. **Link replaces existing targets.** Do not link two copies or use `-e` after linking.
2. In that directory run `omp plugin link .`. This is a per-user link (a junction on Windows), not a copy. Do not edit the installed directory in place.
3. Open a new OMP terminal, including in Orca. Run `/nav-lens health` and `/nav-lens`. Expect the supported host version, active monitoring and `observe`. Nothing has to stay running between sessions. A host launched with `--no-extensions` or `--no-tools` will not discover the link. ACP clients may not surface `notify`; use OMP's terminal for commands.
4. Disable with `omp plugin disable omp-nav-lens`; re-enable with `omp plugin enable omp-nav-lens`. Verify in a **fresh process**. Unlink with `omp plugin uninstall omp-nav-lens`. This does not request deletion of local measurements. Only remove the data directory separately after preserving anything needed. Do not replace a shared plugin lockfile to roll back one plugin.

To update or switch routes, verify the new download first. Close OMP, remove **only your own** link with `omp plugin uninstall omp-nav-lens`, check that the target is absent, then link the new directory or install from Marketplace. Keep the previous directory for rollback.

### OMP Marketplace · Nav Lens 0.3.0 or newer

Use standalone **OMP 19.8.9 or 19.8.8** for this route. The [latest release](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest) includes `marketplace.json`. The catalog points at a version tag and the full reviewed GitHub commit SHA, not `main`. Review both before installing.

```sh
omp plugin marketplace add https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/latest/download/marketplace.json
omp plugin install omp-nav-lens@omp-nav-lens
```

**Update an existing Marketplace install** rather than adding the catalog again:

```sh
omp plugin marketplace update omp-nav-lens
omp plugin upgrade omp-nav-lens@omp-nav-lens --scope user
```

Restart OMP after either operation. Run `/nav-lens en`, then `/nav-lens health`: expect `observe`, `OMP 19.8.9` (or `OMP 19.8.8`) and `Monitoring: active`. To remove this user install: `omp plugin uninstall omp-nav-lens@omp-nav-lens --scope user`, then `omp plugin marketplace remove omp-nav-lens`. This does not erase local measurements.

## Commands

| `/nav-lens` argument | Result |
|---|---|
| none / `status` | Current binding, last projection and weekly decision |
| `today`, `week`, `report` | Current UTC day, Monday-to-date or all retained data |
| `health` / `doctor` | Host check, storage, overhead, decision or error code |
| `export` | Replace the local, aggregate-only `export.json`; no upload |
| `observe`, `assist`, `off` | Passive, opt-in folding or pause in this binding |
| `adaptive` | Next-step advice and verified duplicates for one task |
| `reset`, `help` | Reset live counters and adaptive consent, or show help |
| `en`, `ru` | Switch command messages in this OMP instance and show status without changing mode |

From 0.3.0, `NAV_LENS_LANG=en` or `NAV_LENS_LANG=ru` before launch sets the initial language. Otherwise Nav Lens follows `LC_ALL`, `LC_MESSAGES`, `LANG`, then the system locale (Russian for `ru`, English otherwise). The command list description uses the startup language. No language preference is written to disk; new numeric fields have a separate JSON section.

`off` is not a global preference: subagent factories are independent. Set `NAV_LENS_DISABLED=1` before launching OMP to prevent all Nav Lens storage and processing in that process and inheriting children, or disable the plugin. `NAV_LENS_RETENTION_DAYS` accepts 1–365, default 30. Use the same retention across processes sharing the home; a shorter window prunes earlier. The store is **per OS home**, not per OMP profile.

## One task with adaptive

On standalone OMP 19.8.9 or 19.8.8 with `openai-completions`, run `/nav-lens adaptive` **before** a task. For example, look up usages of a renamed function and check the paths that failed. Then run `/nav-lens week`. The report separates proposed changes, applied changes, guard rejections, unknown outcomes and hint bytes. A new task starts in observe; switching session, branch, project, model, compacting or resetting also ends consent. Use `/nav-lens observe` immediately for unmodified input, or `/nav-lens off` to stop collection here.

- **Search.** Two different verified duplicate occurrences must be present in the same request. The assist checks still apply. A short query marker replaces only the repeated text, never the first result or the saved history.
- **Read, retry and LSP.** After a redundant full read, a hint can point at the visible original. Repeated failures can prompt a path, schema or status check. An uncertain change prompts verification, not another write. Recent evidence can identify a symbol occurrence, a missing server for this file, or an indexing timeout. A cold server list is not proof. Only a read-only default 20 s lookup with confirmed indexing and a sufficient host cap can trigger a suggestion to retry once at 60 s.
- **Delegation.** Only visible task batches count. Overlapping owners can receive a suggestion to split responsibilities. Recommendations about single or separate owners require three earlier comparable, measured rounds including child work, waiting and the coordinator's review response. Missing usage is unknown. Nav Lens never starts, cancels or reroutes an agent.

Hints are fixed English text for the next model request **after** execution, not commands or tool blocks. At most one per request, four per task and 240 UTF-8 bytes each. A repeated cause for the same target needs fresh evidence. Two matching signals are required; silence is not success. Feedback compares at most 16 matched outcomes in 120 seconds. Two unresolved repeats or a regression across at least three pairs (errors, empty replies, calls, bytes or tokens over +10%, or p95 over +25% and +5 ms) pause that strategy. Recovery needs 60 seconds and three distinct new successes. Global safety vetoes still apply. The report distinguishes tool latency from handler time. Usage and text counters are not an invoice or proof of a better answer.

**Rollback.** For behavior only, use `/nav-lens observe`. **Nav Lens 0.5.0 is incompatible with OMP 19.8.9.** To revert the package, close OMP, switch to a compatible host such as 19.8.8, verify the [0.5.0 archive](https://github.com/narimanisakhanov-creator/omp-nav-lens/releases/tag/v0.5.0) against its `SHA256SUMS` and extract it to a new permanent directory. Remove just this plugin with `omp plugin uninstall omp-nav-lens` (Marketplace: use `omp-nav-lens@omp-nav-lens`), run `omp plugin link .` from the extracted package and restart. Verify one command and observe with `/nav-lens health`. Keep the data directory.

## What runs automatically

`today`, `week` and `report` distinguish identical text from safe pairs. They separate reads, subagent searches, rejected searches, missing pairs and eligible repeats. Earlier observations and results never seen in a subsequent request may have no known reason. Main-agent LSP failures are grouped by cause, language and operation: three views of the same failures, not three separate counts. Shared shell output is not assigned to a specific failed command. Restart older processes to get the extended reports consistently.

`tool_result` observes completed executions, not proposed or blocked calls. Direct calls and executed mounted commands count as operations; a bash wrapper counts once too. Nested Eval calls are separate and do not inflate text bytes. Direct UTF-8 bytes exclude media. A mounted LSP action can fail even with shell exit 0. Active LSP tools, empty navigation and visible server failures are different signals. No LSP call is not a violation. Source-shaped paths and noisy searches are heuristics. Neither model IDs nor names of unknown tools are stored. Repeat fingerprints are limited to 256 recent successful read/grep queries in memory. A repeated range is not necessarily waste.

`message_end` provides an assistant timestamp to scope call IDs that providers may reuse. Results are attributed to main or sub bindings; advisor is excluded. No history is imported. A bounded in-memory ledger and a durable event key reject duplicates. A `context` pass recomputes eligibility from the current messages and counts each newly observed candidate once, not once per resend. Ambiguous/missing identifiers can undercount; there is no universal exactly-once ID in OMP. Session transitions reset the live view, compaction clears the snapshot, and `/clear` and `reset` preserve all modes except adaptive. No custom entries are appended to OMP history.

SQLite is provided by the runtime, with transactional updates across processes and a 32 MiB database cap. No remote collector. Under `~/.omp-nav-lens/`: `nav-lens.sqlite`, `daily-YYYY-MM-DD.json`, `weekly-YYYY-MM-DD.json` (Monday), optional `export.json` and bounded `health.json` for faults. Do not share the DB. Reports are updated for data-bearing periods when batches flush (one-shot delay, batch threshold, agent end, command, shutdown). A fresh session checks for pending work, including after sleep. Idle days trigger no timer, report or charge. A forced exit can lose unflushed work; shutdown has a two-second host budget. Storage failures stop optimization, may drop measurements and remain visible in health. Keep a damaged store intact for private diagnosis. See [SECURITY.md](SECURITY.md).

## Safety and the decision rule

Before folding, Nav Lens checks **both** completed searches. A matching byte count is never enough:

- The pattern, path (including globs, exclusions and ranges), case, ignore settings, pagination, effective scope, matched files and full text must agree. Unknown options, missing data and partial results stay verbatim. An edit, rename tool or other non-read-only batch breaks the chain.
- At search completion, Nav Lens compares the reported lines with their numbered lines on disk and fingerprints the matched files, including content outside the displayed lines. Only regular files under the working directory qualify, at most 16 files and 256 KiB combined per search.
- Before folding, both `assist` and `adaptive` recheck that the files still match. If a check fails or cannot be completed, the repeated result stays in full. These checks are not atomic: concurrent writes can still race them, and unsaved editor buffers are invisible.
- Broader heuristics keep recognized security, authentication, permissions, policy, configuration and runtime flag searches verbatim. They can miss sensitive searches. Stay in `observe` (the default) when every byte matters.
- The structured `[Nav Lens: exact duplicate ...]` marker includes the original pattern, target and explicit search options as escaped JSON. The full original stays in the same request. An oversized marker is not used. If the controller fails, OMP gets its original messages, not a placeholder. No query or file fingerprint goes into the reports.

No Read rewriting: OMP already owns cache-aware `compaction.supersedeReads`, stale-result pruning and Spotlight. No changes to code edits, MCP, LSP, approvals, model routing or cache warming. A projection only considers the same search options and byte-identical single text block, 768–16,384 UTF-8 bytes, positive complete code matches. It rejects ambiguous batches, truncation, changed tags, errors and non-code. A non-read-only batch or non-dialog boundary breaks the chain. Only new, observed main calls are eligible on the **openai-completions** API with a verified host version. This is not a guarantee about every endpoint's later transport transformations. The original tool response remains available to OMP. Switching mode may invalidate a cached prefix.

On startup the standalone binary is checked with `--version`; unknown builds are observation-only. This is a compatibility gate, not a future-version integration test. Storage or extension failures, excessive handler time or an increased error share veto assist and revert manual optimization. Weekly screening requires 30 main sessions with code, 1,000 code observations, 100 eligible repeats and ≥2% potential net text bytes. After 100 handler samples the mean must stay ≤1 ms and at most 1% may exceed 5 ms. Error share must not rise once each mode has ≥100 operations. These are conservative screening thresholds, not a causal model. Promotion also needs ≥2% positive full-scenario token effect, zero false folds, no information loss and independently verified non-inferior task quality. Those labels are unavailable in telemetry: **no automatic promotion**. No self-update or scheduled generation.

The version probe checks the installed standalone executable once per process, not a loaded module retained during an update. Restart OMP after updating. A new UTC date without a fresh weekly snapshot conservatively returns manual assist to observe. Only main-agent operations enter the mode error comparison. A pending batch is retried at the next flush, not by polling. The queue holds at most 1,024 entries; long outages can lose measurements. If one JSON report cannot be published, available database aggregates remain readable. Preserve the affected file for diagnosis. SQLite WAL and shared-memory files are additional to the database size; the best-effort 32-entry fault journal can lose simultaneous updates.

## Reproduce the evidence from source

`npm run paired` compares full serialized requests in isolated sessions without the extension and with `observe`, `assist` and `adaptive` with predetermined labels. It checks the calls, original history, repeated presentations, missing originals, false folds and local reports. The fixtures include errors and a task boundary. Offline counts cover the complete request JSON, not actual billing or model quality.

Use Node.js 26 and OMP in PATH. `npm test` covers domain, concurrency and failure cases. `npm run proof` uses fresh real OMP processes and an isolated, scripted loopback HTTP provider. To include preinstalled TypeScript and Python language servers in PowerShell, set `$env:NAV_LENS_TYPESCRIPT='1'` and `$env:NAV_LENS_PYTHON='1'` for the process. `npm run bench` compares provider input and runs a separate synthetic overhead probe. No actual user history is used in tests.

Compare the complete sequence, including unchanged and negative scenarios. Serialized dialogue from the first user message is not provider billing: the system prefix, schemas, provider-specific framing and actual cache credits differ. Offline counts use `omp toks`; do not convert UTF-8 bytes to tokens or money. A common prefix is only a cache proxy. Handler samples are not end-to-end agent latency; process RSS and heap deltas include the runtime and GC. `savedBytes` is net of markers at the context hook, once per unique fold, **not** a server receipt. The scripted answer cannot prove that a model would make fewer calls or solve a task correctly.

## License

[MIT](LICENSE). See [Contributing](https://github.com/narimanisakhanov-creator/omp-nav-lens/blob/main/CONTRIBUTING.md) for development and release checks. Releases are distributed via GitHub, not the npm registry.

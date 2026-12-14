# Contributing and preparing a release

Contributions are welcome under the [MIT license](LICENSE). Open a focused pull request against `main` with a description of the behavior and how you checked it. Use synthetic data only. Do not send local profiles, real transcripts or tool output to CI or maintainers.

## Development

Use Node.js 24.14+ or 26 and OMP 19.6.0 or 19.6.1. No dependency installation, package scripts on install, or API keys are needed. Start with `npm test` and the loopback tests in `npm run proof`. Enable the optional language checks only with installed servers (see the README). `npm run bench` exercises controlled prompts, then measures handler latency, process memory and on-disk bytes. Never run tests from untrusted sources: a scripted OMP tool can really execute. Keep extraction of telemetry allowlisted, bounded and independent of approvals. Add domain and real RPC regression coverage, including cases with nothing to save. Do not use a paid provider for fixtures.

## Release checklist

1. Review the changelog, settings, host support, data schema and migration guarantees. Unknown OMP versions must not silently enable optimization. Re-run the full provider and installation proofs before widening the support list.
2. Test in a clean local directory, including Windows with Unicode paths. Check the real history and provider input, not just counters. Save comparable scenario totals and regressions. Run `npm pack --dry-run --json --ignore-scripts`; inspect every member.
3. From the project root, run `npm pack --ignore-scripts --pack-destination <existing-output-directory>`. Choose an output directory outside the source tree. Unpack into a new empty directory. Point `NAV_LENS_PACKAGE` at the unpacked `package` directory and run `node --test test/install.test.js`. Probe the linked package in a fresh OMP process before switching any existing user installation.
4. Make a separate source ZIP containing only `src/`, `test/`, `.github/workflows/`, `.gitignore`, `package.json`, `LICENSE` and the Markdown guides. Exclude local indexes, runtime reports, backups, logs, build outputs and user configuration. Compare its contents byte-for-byte; generate `SHA256SUMS` for the two release assets outside the source tree.
5. After release approval and successful checks, tag the verified commit and attach the package, source ZIP and `SHA256SUMS` to GitHub Releases. Verify the downloadable files against the hashes. Keep `private: true` to prevent accidental npm publication. Do not push or publish as a side effect of testing.

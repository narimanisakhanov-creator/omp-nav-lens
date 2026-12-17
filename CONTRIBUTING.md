# Contributing and preparing a release

Contributions are welcome under the [MIT license](LICENSE). Open a focused pull request against `main` with a description of the behavior and how you checked it. Use synthetic data only. Do not send local profiles, real transcripts or tool output to CI or maintainers.

## Development

Use Node.js 26 and standalone OMP 19.7.1. Manual installation also supports previously verified 19.6.0 and 19.6.1 hosts. No dependency installation, package scripts on install, or API keys are needed. Start with `npm test` and the loopback tests in `npm run proof`. Enable the optional language checks only with installed servers (see the README). `npm run bench` exercises controlled prompts, then measures handler latency, process memory and on-disk bytes. Never run tests from untrusted sources: a scripted OMP tool can really execute. Keep extraction of telemetry allowlisted, bounded and independent of approvals. Add domain and real RPC regression coverage, including cases with nothing to save. Do not use a paid provider for fixtures.

## Release checklist

Use a trusted Git checkout, Node.js 26, npm, Git, Python 3.10+ as `python` (standard library only), and standalone OMP 19.7.1 on PATH. The source ZIP is enough for the domain and scripted OMP tests; release tooling additionally checks the Git revision.

1. Review host support, privacy and migration guarantees; unknown hosts must not enable optimization. Match `package.json`, `CHANGELOG.md`, the two READMEs and [RELEASE.md](RELEASE.md). Reuse both sections of that template: benefit, audience and changes, verified hosts, installation and update, first command and result, limitations, checks and files. Keep `private: true`.
2. Before widening support, run `npm test` and `npm run proof` including the available preinstalled language servers. Check the real history and provider input, not just counters. Run `npm run proof:package`: a disposable `.tgz`, source ZIP and HTTP catalog exercise the parser, pin, install dry run, local-source Marketplace install/upgrade/uninstall and manual link in isolated profiles. No GitHub fetch, real profile, API key or live model is needed. A dirty checkout's temporary catalog tests parsing only; it is **not** a release.
3. On the final clean, reviewed commit repeat those checks. Use `npm run release:build -- <version> <full-sha> <new-absolute-directory-outside-repo>` to prepare the four assets. The build compares archive members with the checkout and rejects a different SHA, unexpected files or an occupied destination. Never distribute a preview pin. For a new source file, review the allowlist in `scripts/release.py` before adding it.
4. After approval, manually dispatch **Release Nav Lens** on `main`. Specify the exact X.Y.Z and tested commit SHA. A run defaults to build-only. Publishing needs an explicit `publish` choice and confirmation of the same proof SHA. The hosted runner checks domain tests and artifacts, not the standalone host; the proof SHA is the operator's attestation. Never reuse or move a tag. If an upload failed after tag creation, inspect the tag and any draft before recovery; a duplicate run will not overwrite either.
5. **Only after publication**, from a clean checkout of that exact commit, run `npm run proof:published -- <full-sha>`. This separate online check downloads the public catalog, verifies the tag, SHA, package and source hashes, installs the GitHub pin into a fresh user home, verifies the cache target, commands and bilingual health, then uninstalls only that isolated copy. The `latest` URL must still point at that release. It does not publish or edit a user's plugin list.

## Проверка выпуска

Проверяй только доверенные исходники. В чистом Git-каталоге запусти `npm test`, `npm run proof` и `npm run proof:package` на проверяемом OMP. Последняя команда требует `python` от 3.10, использует только стандартную библиотеку и временные профили. Для локальной сборки укажи версию, полный SHA и новый каталог вне проекта: `npm run release:build -- <версия> <SHA> <каталог>`. Не распространяй проверочные файлы из незакоммиченного дерева.

Шаблон — [RELEASE.md](RELEASE.md). Выпуск не стартует при push. Вручную запусти **Release Nav Lens** на `main`, проверь сборку и только после одобрения явно подтверди публикацию и SHA проверенного коммита. После публикации выполни `npm run proof:published -- <SHA>` из чистой копии этого коммита: проверка обращается к публичному GitHub, сверяет файлы и устанавливает только этот продукт во временный профиль.

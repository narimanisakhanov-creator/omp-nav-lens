# Changelog

## 0.5.1

- `adaptive` now supports standalone OMP 19.8.9 and 19.8.8. `assist` adds 19.8.9 to 19.6.0, 19.6.1, 19.7.1, 19.8.6 and 19.8.8.
- Nav Lens checks grep lines against disk. Both modes recheck file freshness before folding. Concurrent writes can still race these checks; unsaved buffers are invisible. Stronger authentication and configuration heuristics can still miss cases. `observe` remains the default; look for `[Nav Lens: exact duplicate ...]` to audit folds.
- `adaptive` поддерживает отдельный OMP 19.8.9 и 19.8.8. Для `assist` к версиям 19.6.0, 19.6.1, 19.7.1, 19.8.6 и 19.8.8 добавлена 19.8.9.
- Nav Lens сверяет строки grep с диском. Перед свёрткой оба режима повторно проверяют актуальность файлов. При параллельной записи возможны гонки, несохранённые правки не видны. Усиленные эвристики могут пропустить запросы об авторизации и настройках. По умолчанию остаётся `observe`; свёртки видны по пометке `[Nav Lens: exact duplicate ...]`.

## 0.5.0

- Added one-task `/nav-lens adaptive` on OMP 19.8.8: stricter grep admission and optional next-step hints for reads, recovery, LSP and delegation. New counters distinguish incomplete evidence, unknown outcomes and the cost of hints. `observe` is still the default.
- На OMP 19.8.8 команда `/nav-lens adaptive` включает на одну задачу строгий отбор дублей grep и подсказки для чтений, ошибок, LSP и поручений. Отчёт показывает неопределённые исходы, неполные данные и затраты на подсказки. По умолчанию остаётся `observe`.

## 0.4.0

- `assist` now checks both original events, matched file revisions and the effective search scope. It keeps partial results and detected security, policy and configuration checks in full. Markers name the query and scope; a controller failure leaves the original context intact.
- Added repeat and LSP breakdowns without storing queries or file fingerprints, plus a controlled full-request comparison (`npm run paired`). Added standalone OMP 19.8.6 and 19.8.8. `observe` is still the default.
- `assist` сверяет оба события, ревизии файлов и область поиска. Неполные результаты и распознанные проверки безопасности, политик и настроек остаются целиком. В пометке видны запрос и цель. При сбое контроллера контекст не меняется.
- В отчётах появились причины повторов и ошибок LSP без сохранения запросов и отпечатков файлов. Добавлены парный эксперимент (`npm run paired`) и поддержка OMP 19.8.6 и 19.8.8. Стартовый режим — `observe`.

## 0.3.0

- Switch command messages with `/nav-lens en` or `/nav-lens ru`, or set `NAV_LENS_LANG` before startup. Stored report data and default `observe` behavior are unchanged.
- Added standalone OMP 19.7.1 to the exact host list alongside 19.6.0 and 19.6.1. Added a version- and commit-pinned Marketplace release catalog while keeping the verified manual package route.
- Сообщения команд доступны на русском и английском. Язык меняется через `/nav-lens ru`, `/nav-lens en` или `NAV_LENS_LANG`. Формат сохранённых отчётов и стартовый `observe` не менялись.
- К проверенным версиям OMP 19.6.0 и 19.6.1 добавлена 19.7.1. В каталог Marketplace включены тег и полный SHA коммита; ручная установка из архива сохранена.

## 0.2.1 — 2026-12-15

- Added OMP 19.6.1 to the verified host range alongside 19.6.0 and declared the supported OMP peer range in package metadata.

## 0.2.0 — 2026-12-14

First public release, under the MIT license.

- Local, bounded cross-session aggregates, separate agent roles and offline daily/weekly reports. Added status, health, time ranges and export to `/nav-lens`.
- Added conservative readiness checks and runtime rollback. Automatic promotion is intentionally unavailable without independent quality evidence.
- Removed model-facing navigation hints: a hint costs input even when it changes nothing. Recommendations now belong to the on-demand report.
- Restricted folding to explicitly enabled, eligible main-session searches on the tested host and transport family. Reject ambiguous batches and large outputs. Match repeated tool identifiers by assistant batch.
- Extended provider-side measurements, failure, lifecycle and installation coverage.

## 0.1.0 — local prototype

- Session counters, opt-in hints, exact search folding and a loopback RPC comparison.

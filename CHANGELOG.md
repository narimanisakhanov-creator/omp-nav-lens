# Changelog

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

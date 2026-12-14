# Changelog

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

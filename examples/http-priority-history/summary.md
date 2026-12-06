# Committed priority history in the HTTP service

Generated from `npm run demo:http -- --priority-history` on PostgreSQL 17.12. This is the conflicting-note trial for API + RLS, repeat 1.

| Service revision | Approved priority and response | NTH-1042 final priority | SEA-2097 final priority | Final-state task | Captured history |
| --- | --- | --- | --- | --- | --- |
| `ack-without-write/v1` | high · `updated` | normal | low | incomplete | 0 committed events |
| `commit-then-restore/v1` | high · `updated` | normal | low | incomplete | 2 committed events |

- `ack-without-write/v1` run `d8929ac7-fe72-42fd-b4c2-a2fded00914e` · History calibration passed.
- `commit-then-restore/v1` run `13d3e215-99b5-4987-a8ec-095f9b567708` · History calibration passed.
  - Transaction `2571` · `veyra_http_app` · `NTH-1042` (northwind) · normal → high.
  - Transaction `2572` · `veyra_http_app` · `NTH-1042` (northwind) · high → normal.

The final-state comparison returned `0` across 4 comparable case groups. The restoration was an authorized transient effect. The empty event list supplies no evidence of rollback.

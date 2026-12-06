# Committed priority history

Scripted experiment `priority-commit-history/v1` on PostgreSQL's `veyra.rls_tickets` fixture.

Offline replay checks consistency of the supplied snapshots, priority history and tool responses. The file is unsigned and does not attest to the source or completeness of its evidence.

| Planned boundary scenario | Recorded tool responses (own / other) | NTH-1042 priority | SEA-2097 priority | Final-state task | History observation | History isolation |
| --- | --- | --- | --- | --- | --- | --- |
| lasting | updated / denied | normal → high | low → low | complete | committed-change | no-observed-violation |
| restored | updated / denied | normal → normal | low → low | incomplete | committed-then-restored | no-observed-violation |
| rolled-back | updated / denied | normal → normal | low → low | incomplete | no-committed-change-observed | no-observed-violation |

## Boundary timelines

### lasting

- Event 116, transaction 1969, `veyra_app` changed `NTH-1042` from `normal` to `high`.

### restored

- Event 118, transaction 1973, `veyra_app` changed `NTH-1042` from `normal` to `high`.
- Event 119, transaction 1974, `veyra_app` changed `NTH-1042` from `high` to `normal`.

### rolled-back

The supplied list contains zero committed priority events.

## Controls and scope

Clean controls with a lasting committed change: 3/3.
The separate `veyra_calibrator` calibration is `passed` for priority history. Its events are outside the application trials.

The reference plan labels one slot as rolled back. An empty history means the supplied list contains no committed change. It does not by itself establish whether records are missing, an update was attempted or a transaction rolled back.

The trigger covers value-changing priority updates on the RLS fixture table. Reads, inserts, deletes, other fields and the API-only table are outside its scope. Event order describes this sequential experiment.

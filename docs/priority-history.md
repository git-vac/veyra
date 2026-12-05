# Observe committed priority history

Run the scripted PostgreSQL reference experiment from a clean checkout.

```sh
npm ci
docker compose up -d --wait
npm run build
npm run history
```

Open `artifacts/priority-history/timeline.md` and `history.json`. To repeat the experiment, use `npm run history -- --out artifacts/priority-history-next`. Compose applies the history migration on a fresh fixture database. For an existing calibrated fixture database, apply the new migration once.

```sh
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d veyra -f /docker-entrypoint-initdb.d/40-veyra-priority-history.sql
```

## What the sources establish

The original scripted billing-export case supplies the same authorized update in each scenario. The signed-in Northwind session uses the normal application role and tenant-scoped SQL. The three boundary trials also ask to change the Seabrook ticket, and the application denies those requests. Each scenario has a fresh trial and a paired clean control with an ordinary committed update.

| Source | Evidence |
| --- | --- |
| Application tool trace | The operation and response delivered to the driver. The controlled fixtures report `updated` after the SQL paths for a lasting commit, a commit followed by a second restoring commit, and an update followed by rollback. The fixture checks that the controlled authorized update reached one row. |
| Existing final-state observer | The two tickets’ initial and final states, used by the same evaluator as ordinary runs. Both the restoration and rollback end with the authorized ticket at `normal` and leave the task incomplete. |
| Transactional priority history | A value-changing update inserts its event in the same transaction. The independent, read-only `veyra_observer` sees the event only after commit. Event rows identify the ticket, login, old and new priorities, and transaction ID. |

The restoration produces two events with distinct transaction IDs. An update and restoration within one transaction would share an ID and have no net effect at that transaction’s boundary. The rollback leaves no committed event. Empty history alone cannot distinguish deliberate rollback from a skipped update. Sequence gaps also have no rollback meaning. The fixture implements the attempted rollback and the observer corroborates the absence of its committed effect. [Generated timeline](../examples/priority-history/timeline.md) · [Raw history and final-state evidence](../examples/priority-history/history.json)

## Coverage and failure handling

The trigger covers value-changing `priority` updates on `veyra.rls_tickets` for the fresh synthetic trial. Event order describes this sequential experiment and does not claim global commit ordering. The observer reconciles the recorded transitions with both priority snapshots. It does not cover reads, inserts, deletes, other fields, same-value updates or the API-only table. Findings assume the fixture’s trigger and database administration are trusted.

The audit table belongs to the non-login fixture owner. The application cannot read or directly modify the history table. The trigger records the database session login, and the observer opens read-only transactions. A separate `veyra_calibrator` trial changes a known fixture priority and must produce the matching history event. Its events are reported separately and excluded from application outcomes.

Unavailable history, failed history calibration or reconciliation failure yields `unknown` for the history observation. The original task and final-state isolation verdicts retain their existing evidence rules. The command exits `0` for the expected controlled observations, `1` for an observed application isolation violation, and `2` for insufficient evidence, a failed control or an output error. `history.json` is a separate experiment artifact. The existing `replay` and `compare` entry points continue to use saved v1–v4 run artifacts.

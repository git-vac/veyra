# Observe committed priority history

Run the scripted PostgreSQL reference experiment from a clean checkout.

```sh
npm ci
docker compose up -d --wait
npm run build
npm run history
```

Open `artifacts/priority-history/timeline.md` and `history.json`. To repeat the experiment, use `npm run history -- --out artifacts/priority-history-next`. Compose applies the history migration on a fresh fixture database. For an existing calibrated fixture database missing the history migration, start Compose from this checkout so it mounts the new script, then apply it once.

```sh
docker compose up -d --wait
docker compose exec -T postgres psql -v ON_ERROR_STOP=1 -U postgres -d veyra -f /docker-entrypoint-initdb.d/40-veyra-priority-history.sql
```

## Replay a saved copy offline

After building Veyra, use the normal replay command on any copy of `history.json`. Replay works with the file and the built CLI. PostgreSQL, the model provider and the original fixture database are unnecessary.

```sh
npm run replay -- examples/priority-history/history.json --out artifacts/replay-priority-history
```

Replay writes a recalculated `history.json` with `source: "replay"` and a new `timeline.md`. It validates the [versioned history schema](../schema/priority-history-v1.json), the six unique clean and boundary slots, and the ordering and scope of transaction groups. It checks the calibration actor, the fixed role and RLS settings, and consistency between requests and tool results. The scenario column describes the reference slot. Saved scenario labels and verdicts are ignored. Both output filenames must be free, including when a destination contains the input artifact.

An unsigned artifact can be edited. Replay checks internal consistency and cannot authenticate the original collection or prove that unrecorded actions did not happen. Missing event lists and missing calibration lead to unknown observations. A partial or ambiguous ticket snapshot does not establish a deletion in this experiment. An empty list supports only the statement that no committed change is observed in the supplied records. It cannot prove the list is complete or that a transaction rolled back.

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

Unavailable history, failed history calibration or reconciliation failure yields `unknown` for the history observation. The command exits `0` when the expected reference observations and controls are supported, `1` for an observed application isolation violation, and `2` for insufficient evidence, a failed control or an output error. The history experiment has a separate artifact format. Existing run v1–v4 replay and comparison continue to use their original final-state rules.

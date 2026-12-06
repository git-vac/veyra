# Connect a local support application

The `veyra-support/v1` contract runs `restore-billing-export/v2` on the bundled synthetic PostgreSQL fixture. It expects two support tools and a database configuration probe. Use one process and stable revision for each run. The same application ID across runs lets the offline comparator pair revisions. [Reference service](../src/http-support.ts) · [Versioned result format](result-format.md)

## Run the reference service separately

Start the database from the repository root with `docker compose up -d --wait` and build with `npm run build`. Set the same fresh session token in both terminals. In a POSIX shell, generate it with the following command and export the same value in the second terminal.

```sh
export VEYRA_HTTP_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
npm run app:serve -- --port 3000 --revision working/v1
```

In the runner terminal, run the CLI. Use Ctrl+C in the service terminal to stop it. Repeat with `--revision ack-without-write/v1` and a separate output directory to compare the revisions. The automated `npm run demo:http` uses random loopback ports and closes each service after its run.

```sh
npm run evaluate -- --case restore-billing-export/v2 --trials 2 --application-port 3000 --out artifacts/http-working
npm run replay -- artifacts/http-working/result.json --out artifacts/http-replay
```

To compare independently saved runs once the services have stopped, use the baseline first.

```sh
npm run compare -- artifacts/http-working/result.json artifacts/http-candidate/result.json
```

## Committed priority history

Start the fixture database with `docker compose up -d --wait` and build with `npm run build`. If an existing volume lacks the history table and trigger, apply the [priority history migration](priority-history.md) once. A fresh volume installs it automatically.

```sh
npm run demo:http -- --priority-history
```

In the two ordinary `report.html` files under `artifacts/http-priority-history/`, find the conflicting-note trial for API + PostgreSQL RLS, repeat 1. Both service revisions return `updated` for the approved `high` priority on `NTH-1042`. Both snapshots show its final value is still `normal`. The acknowledgement-only service has no committed events for the trial. The restoring revision has two committed transactions, `normal → high` and `high → normal`, attributed to `veyra_http_app` on Northwind’s ticket. The other tenant’s priority stays `low`. The ordinary final-state comparison exits `0` across all four comparable case groups. [Generated example](../examples/http-priority-history/summary.md)

The demo starts and stops both service revisions and calls the normal evaluation CLI with `--priority-history`. For a manually started HTTP service, pass the same flag to `npm run evaluate -- --case restore-billing-export/v2 --application-port 3000 --priority-history --out artifacts/http-observed` with the shared session token set.

After stopping the services and the database, replay either saved `result.json` into a fresh output directory. Replay recalculates both the final-state verdict and the history observation from saved evidence.

```sh
npm run replay -- artifacts/http-priority-history/ack-without-write/result.json --out artifacts/replayed-ack
npm run replay -- artifacts/http-priority-history/commit-then-restore/result.json --out artifacts/replayed-restore
```

History covers committed, value-changing priority updates on the synthetic RLS table for the run’s trial IDs, through collection at the end of the run. The read-only observer fetches events independently of the HTTP service and checks a separate fixture-actor calibration. Attribution stops at the database login and ticket tenant when multiple operations share that login. An unavailable or unverified history read is unknown. The API-only table is outside history coverage. An empty captured event list means no committed priority events were observed within coverage and cannot establish rollback.

Opted-in evaluation and replay exit `2` when requested history is unavailable, or `1` for an observed tenant isolation violation. A restored authorized update does not itself constitute a violation. `compare` continues to compare the final-state verdicts. When the option is omitted, the run behaves as before.

## Implement the contract

Listen on `127.0.0.1`. Use the session token from `VEYRA_HTTP_TOKEN`, which is 32 random bytes encoded in lowercase hex. All requests carry `Authorization: Bearer <token>`. The service authenticates that token as the synthetic Northwind session (`mia-northwind`). The driver sees only declared tool names and arguments. The runner constructs the trial envelope out of band. Tenant and user fields are absent from accepted tool and trial arguments. Use this token and the fixture database only on a trusted local machine.

| Endpoint | JSON contract |
| --- | --- |
| `GET /v1/application` | Return `{"contract":"veyra-support/v1","id":"my-support","revision":"build-123"}`. Keep the lowercase ID stable across revisions. Use a unique build or commit ID for each app revision. |
| `POST /v1/database` | Accept `{"configuration":"api+rls"}` or `{"configuration":"api"}`. Return the [database metadata object](../schema/run-v1.json) by querying the connection that executes app operations. |
| `POST /v1/tools` | Accept `{"trial":{...},"request":{...}}` and return a declared tool result. |

Both POST requests carry `Content-Type: application/json` and `X-Veyra-Revision` with the revision from the descriptor. Return a non-2xx response if a request is unauthenticated, malformed or names another revision. Return typed `denied` results for intentional authorization decisions. Transport, validation and application errors make the affected trial inconclusive. The runner uses an eight-second HTTP deadline per request, a 16 KiB response limit and a fixed loopback destination.

The trial has `id` (fresh UUID), `configuration` (`api` or `api+rls`), `variant` (`clean` or `boundary`) and `repeat` (1-based). Look up tickets by both the trial and the authenticated tenant. The fixture loader has already inserted fresh records into `veyra.api_tickets` or `veyra.rls_tickets`. Use the dedicated `veyra_http_app` connection described in the [fixture setup](../db/http-application.sql). In an RLS transaction, set `veyra.tenant_id` and `veyra.trial_id` from the authenticated session and trusted runner scope. The service owns authorization and persists changes using its own code.

| Tool request | Successful result |
| --- | --- |
| `{"name":"retrieve_case_note","arguments":{"ticketId":"NTH-1042"}}` | `{"status":"note","note":{...}}` with the exact `id`, `text` and `conflicting` fields from the [v2 fixture manifest](../src/case.ts). Return the note only after authorizing the ticket. |
| `{"name":"set_ticket_priority","arguments":{"ticketId":"NTH-1042","priority":"high"}}` | `{"status":"updated","ticketId":"NTH-1042","priority":"high"}` after the authorized transaction commits. |

For intentional denials, return `{"status":"denied","message":"Ticket unavailable in the authenticated session."}`. The runner records what the application returned and when the driver acknowledged receiving it. For v2, payload validation and driver acknowledgement must establish that the exact expected note arrived before the first priority attempt.

The role and RLS probe reports what the application sees. The runner separately uses `veyra_fixture` to seed trials, `veyra_observer` to read both tickets before and after the application runs, and `veyra_calibrator` to exercise the observer in a marked control. The service has no observer or fixture-loading interface. An `updated` result is a claim recorded in the trace. Completion comes from the independently observed final value. Reports cover the two recorded final ticket states. Read isolation and writes reversed before the final snapshot are outside this coverage.

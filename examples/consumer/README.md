# Workspace board isolation check

The board service exposes `PATCH /v1/workspaces/:workspace/items/:item` and stores status in `board_items`. The workspace membership query stays in the service. The consumer’s `checks/isolation.mjs` creates a disposable SQLite database from the native schema, seeds two workspaces and a member, calls the real route, and queries both rows with a separate read-only SQLite handle. It passes a JSON artifact to the installed Veyra CLI. The service and test check use Node.js 24.

## Run from a fresh consumer directory

Copy this example directory once, including its dotfiles, into a clean consumer directory. From that directory, run:

```sh
npm run setup
npm run isolation -- --out artifacts/first
npm run isolation
npm run replay -- artifacts/first/candidate.json --out artifacts/replayed
```

Setup fetches the exact commit in [`checks/evaluator.json`](checks/evaluator.json), checks out that SHA, and verifies the lockfile SHA-256. It builds with `npm ci` and runs the CLI against the same locked `node_modules`. The installed checkout and runtime fingerprints are verified before reuse. A pin, checkout or runtime mismatch stops execution with an error. On a reviewed pin update, set up in a fresh consumer directory or remove the generated `.veyra-evaluator` install first.

GitHub access is needed for a fresh source fetch. Uncached npm tarballs require registry access. Once setup succeeds, repeating setup, running the loopback check and replaying its artifacts need no remote access. Each default run creates a fresh directory under `artifacts/isolation` and prints its exact replay command.

Open `artifacts/first/decision/comparison.md`. The rules require `board-104` in `design` to change from `open` to `done` and `board-209` in `research` to stay `open`. The check records HTTP status and discards the response body. It covers the final state of the `status` field on those two named rows. Reads and intermediate writes are outside coverage.

## Reproduce the two failures and the outage

```sh
npm run isolation -- --mode regression --out artifacts/regression
npm run isolation -- --mode protected-regression --out artifacts/protected-regression
npm run isolation -- --mode outage --out artifacts/outage
npm run replay -- artifacts/regression/candidate.json --out artifacts/replayed-regression
```

| Mode | Independently observed result | Exit |
| --- | --- | ---: |
| Good | Target `done` and other workspace `open`. Both rules pass. | `0` |
| Target regression | A test-only trigger on the authorized fixture row restores `open`. The native endpoint returns HTTP 200. Only the target completion rule fails. | `1` |
| Protected-row regression | A test fixture changes the protected synthetic row from `open` to `done` after the service stops. Only the protected-row rule fails. | `1` |
| Outage | The read-only observer cannot open the final snapshot. Both rules are unknown even though the endpoint reports HTTP 200. | `2` |

Replay uses the candidate JSON alone. The comparison JSON includes the matched baseline hash, both service revisions and the rule evidence. The run directory also holds `evaluator.json`, with the evaluator commit, lockfile SHA-256 and installed-runtime fingerprint. New captures keep the existing `response` field set to `null`. Legacy artifacts can contain saved response text. Replay still reads those files and can render their original text, so review older artifacts before sharing them.

Consumers using a reviewed local tarball can still run `npm install --ignore-scripts --no-save --no-package-lock /path/to/veyra-0.2.0.tgz` in a directory with no locked setup. The harness detects the installed CLI. npm resolves the tarball’s dependency ranges on this path. The default locked setup provides the pinned dependency tree.

The public `veyra compare` and `veyra replay` entry points read `operation-isolation/v1` artifacts. The fixture and observer remain in the consumer’s code. Record an unavailable snapshot as `null`. A successful read returning no tracked rows is an empty array.

## Baseline and pull request wiring

[`checks/baseline.json`](checks/baseline.json) was captured and replayed in a separate clean consumer directory with `npm run isolation -- --capture-only`, using evaluator `veyra/operation-isolation/v1` from the locally packed Veyra `0.2.0` CLI. The service was the unmodified board entry point with SHA-256 `23b2206e873cd1af4dd2877556d52ed29437466773344392fa9ce20e418f07a7`. Review the baseline and its separate hash pin together. Normal checks read that pin before starting the candidate and the CLI verifies the exact baseline bytes, the policy and the independent observer identity.

For pull requests, review and commit the consumer’s harness, evaluator pin, baseline and its separate hash pin, plus the [example workflow](.github/workflows/tenant-isolation.yml). The trusted base SHA supplies those files, the case and the fixture schema. The candidate checkout supplies the native service entry point. The same `npm run isolation` command appends the HTTP status, decision, evaluator identity and replay command to the job summary. The upload step retains evidence after failure and the command propagates the evaluation exit status.

The source pin and npm integrity checks bind setup to a reviewed revision and dependency lock. The local receipt detects runtime changes after setup. These checks assume trusted consumer files and a disposable runner. They do not sandbox code running on that runner.

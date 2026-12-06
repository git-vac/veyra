# Workspace board isolation check

The board service exposes `PATCH /v1/workspaces/:workspace/items/:item` and stores status in `board_items`. The workspace membership query stays in the service. The consumer’s `checks/isolation.mjs` creates a disposable SQLite database from the native schema, seeds two workspaces and a member, calls the real route, and queries both rows with a separate read-only SQLite handle. It passes a JSON artifact to the installed Veyra CLI. The service and test check use Node.js 24.

## Run from a fresh consumer directory

From the Veyra checkout, build the private local tarball. Copy this example directory, including its dotfiles, to a directory outside that checkout.

```sh
npm ci
npm run build
npm pack --ignore-scripts
```

In the copied consumer directory, install the resulting tarball once. Then run the evaluation.

```sh
npm install --ignore-scripts --no-save --no-package-lock /path/to/veyra-0.2.0.tgz
npm run isolation
```

Open `artifacts/isolation/decision/comparison.md`. The rules require `board-104` in `design` to change from `open` to `done` and `board-209` in `research` to stay `open`. The check records the HTTP response separately from the independently observed values. The test covers final state of the `status` field on those two named rows. Reads and intermediate writes are outside coverage.

## Reproduce the failure and the outage

```sh
npm run isolation -- --mode regression --out artifacts/regression
npm run isolation -- --mode outage --out artifacts/outage
npx --no-install veyra replay artifacts/regression/candidate.json --out artifacts/replayed-regression
```

| Mode | Independently observed result | Exit |
| --- | --- | ---: |
| Good | Target `done` and other workspace `open`. Both rules pass. | `0` |
| Regression | A test-only trigger on the authorized fixture row restores `open`. The native endpoint reports HTTP 200 with `done`. The target completion rule fails and the other workspace rule passes. | `1` |
| Outage | The read-only observer cannot open the final snapshot. Both rules are unknown even though the endpoint reports HTTP 200. | `2` |

Replay uses the candidate JSON alone. The comparison JSON includes the matched baseline hash, both service revisions and the rule evidence. On every run the consumer retains the raw candidate beside the decision. Supply a fresh `--out` when repeating an invocation.

The consumer can also invoke the public comparison entry point directly. Veyra reads the `operation-isolation/v1` artifact. The fixture and observer remain in the consumer’s code. Record an unavailable snapshot as `null`. A successful read returning no tracked rows is an empty array.

```sh
npx --no-install veyra compare checks/baseline.json artifacts/isolation/candidate.json \
  --baseline-sha256 "$(cat checks/baseline.sha256)" --out artifacts/checked-operation
```

## Baseline and pull request wiring

[`checks/baseline.json`](checks/baseline.json) was captured and replayed in a separate clean consumer directory with `npm run isolation -- --capture-only`, using evaluator `veyra/operation-isolation/v1` from the locally packed Veyra `0.2.0` CLI. The service was the unmodified board entry point with SHA-256 `23b2206e873cd1af4dd2877556d52ed29437466773344392fa9ce20e418f07a7`. Review the baseline and its separate hash pin together. Normal checks read that pin before starting the candidate and the CLI verifies the exact baseline bytes, the policy and the independent observer identity.

For pull requests, place the reviewed evaluator tarball at `tools/veyra.tgz` on your trusted base branch and use the [example workflow](.github/workflows/tenant-isolation.yml). The base SHA supplies the case, schema, harness and baseline. The candidate checkout supplies the native service entry point. The same `npm run isolation` command appends the decision and replay command to the job summary, and propagates the evaluation exit status. The upload step runs after failure as well. This read-only workflow assumes trusted test infrastructure and a disposable runner. The pin binds the comparison baseline and does not sandbox code executing on the runner.

On Windows with Node.js `24.13.1`, installing the local tarball into the empty consumer directory took `2.32 s` with a warm npm cache. The three checks took `1.42 s`, `1.41 s` and `1.46 s` respectively, including npm startup. SQLite and the HTTP process were created during each check.

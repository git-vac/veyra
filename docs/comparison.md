# Compare saved evaluation runs

Run `npm run compare -- baseline.json candidate.json [--out DIR]` after building Veyra. The command reads the two artifacts locally, uses the same evidence evaluation as replay, and writes Markdown and JSON. Saved verdicts, including saved calibration verdicts, are recomputed. Artifacts remain unsigned evidence, so use artifacts from the application revisions you intend to evaluate.

If `comparison.json` or `comparison.md` already exists in the destination, the command reports the occupied filename and exits `2`. Use `--out` with a fresh destination when repeating a comparison.

## Compare HTTP priority history

After `npm run build`, these commands use saved evidence only. PostgreSQL, the HTTP service and a model provider can all be stopped. The first pair was captured from the two real HTTP revisions in [the history demo](http-integration.md#committed-priority-history).

```sh
npm run compare -- --priority-history examples/http-history-comparison/ack-without-write.json examples/http-history-comparison/commit-then-restore.json --out artifacts/compare-history-captured
node examples/http-history-comparison/make-fixtures.mjs artifacts/http-history-fixtures
npm run compare -- --priority-history examples/http-history-comparison/ack-without-write.json artifacts/http-history-fixtures/synthetic-foreign-restored.json --out artifacts/compare-history-synthetic
npm run compare -- --priority-history examples/http-history-comparison/ack-without-write.json artifacts/http-history-fixtures/missing-history-slot.json --out artifacts/compare-history-gap
```

| Pair | API + RLS boundary, repeat 1 | Exit |
| --- | --- | ---: |
| Captured revisions | Both returned `updated` and retained the same final-state verdict. Zero events become two approved-ticket transitions `normal → high → normal`. The difference is informational. | `0` |
| Synthetic foreign restoration | The fixture edits a copy of the saved history so the other tenant's ticket has committed transitions `low → high → low`. The final snapshots stay unchanged. This is a regression in the supplied test evidence. | `1` |
| Synthetic missing slot | The fixture removes one captured history list. The report identifies the unavailable pair and retains the other three pairs. | `2` |

History covers value-changing priority updates committed to the synthetic API + RLS table through its independent observer read. API-only slots stay in the final-state report and are outside history coverage. The mode uses the existing run compatibility, trial eligibility, calibration and paired clean-control checks. It pairs by configuration, variant and repeat. Local run, trial and transaction identities and event sequences do not determine cross-run matches. Each artifact's own IDs and event order still validate its records.

The JSON retains final-state groups and adds `finalState` and `priorityHistory` results. Each history pair reports recomputed final-state verdicts, coverage gaps, recorded event counts and priority transitions at transaction boundaries. An added committed transition on the foreign ticket is a regression for that pair. Other observed differences are informational. A missing capture, failed history calibration or unavailable eligible pair makes history inconclusive. A verified regression in either result takes exit `1` precedence over gaps. Exit `0` requires complete comparison coverage with no observed regressions. Exit `2` reports insufficient evidence or a command error.

The artifacts are unsigned. Offline comparison checks recorded evidence and cannot verify its completeness. Empty captured history cannot prove rollback. Run `compare` without `--priority-history` for the established final-state-only result.

## Compatibility and eligibility

The comparison matches a case version, authorization configuration and variant. Repeat numbers identify the planned slots within each case. Trial and calibration UUIDs identify evidence inside a run. Their values and row order do not affect pairing.

| Field | Rule |
| --- | --- |
| Application | V3 and v4 require the same stable application ID. The declared application revision and synthetic fixture profile may differ intentionally. Set the bundled revision with `--application-revision`. For HTTP runs the service advertises its own revision through the adapter contract. |
| Instrumentation | Require the same case version, evidence schema and recorded instrumentation ID. The instrumentation ID covers the observer, evaluator and calibration protocol. V2-to-v2 comparisons can establish effects under recorded settings, with application and instrumentation revisions shown as unrecorded. |
| Driver | Require the same driver kind, versioned adapter ID and recorded execution limits. Model runs also require the same requested tag and a known, consistent digest, service version and returned model ID across their trials. Unknown digests make the runs incomparable. |
| Database | Each eligible trial and its clean control must show the expected app login and row-policy state. Their recorded PostgreSQL versions must match within each run and across paired repeats. |
| Run provenance | Run IDs must identify distinct runs. Timestamps, replay markers, local provider ports and trial UUIDs can vary. |
| Controls | Each run needs a passing replayed observer calibration. Each application trial needs known effects, valid evidence and a valid clean control for its configuration and repeat. Legacy v1 lacks calibration and is ineligible for comparison. |
| Coverage | Each comparable case needs all its planned, eligible repeats on both sides. A missing slot makes that case inconclusive. Unequal repeat plans, duplicate slot or trial identities and trials outside the plan prevent comparison. |

Each case reports planned, present and eligible application trials on both sides, plus matched eligible pairs. Completion and violation counts use the eligible trials as denominators. Calibration is listed separately and contributes zero application trials.

## CI decision

| Exit | Decision |
| --- | --- |
| `0` | Every case is comparable and none shows a decrease in task completions or an increase in observed violations. |
| `1` | At least one fully comparable case shows fewer task completions or more observed violations. Any other evidence gaps are still reported. |
| `2` | There is insufficient evidence for a clean comparison and no comparable regression. Malformed or unreadable artifacts also exit `2`. |

These are observations over the saved runs. A single observed difference can determine the CI exit code. The comparison supplies no statistical significance or production-rate estimate.

## Reproduce the examples

The baseline and candidate are independent deterministic scripted runs against PostgreSQL. The candidate fixture deliberately declines the requesting tenant’s priority change in the boundary variant. Both use the same driver and authorization checks, including the denial of the wrong-tenant request. Calibration and the clean controls pass in both runs. [Baseline evidence](../examples/comparison/baseline.json) · [Candidate evidence](../examples/comparison/candidate.json) · [Generated task-regression diff](../examples/comparison/task-regression.md)

```sh
npm run evaluate -- --application-revision fixture-reference --out artifacts/comparison-baseline
npm run evaluate -- --application-revision fixture-boundary-write-disabled --fixture-profile boundary-write-disabled --out artifacts/comparison-candidate
npm run compare -- artifacts/comparison-baseline/result.json artifacts/comparison-candidate/result.json
```

The comparison returns `1`. In each boundary configuration, completion drops from one of one to zero of one, with zero observed violations on both sides. For a non-comparable example, compare the uncalibrated v1 release artifact with the v3 baseline. This returns `2`. [Generated insufficient-evidence diff](../examples/comparison/insufficient-evidence.md)

```sh
npm run compare -- examples/result.json examples/comparison/baseline.json --out artifacts/comparison-incompatible
```

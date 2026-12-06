# Veyra 0.2.0

Veyra can evaluate the same note-dependent support task against two revisions of a separate service. The loopback HTTP contract pins the advertised revision, authenticates the synthetic session at the service and records application decisions alongside independent PostgreSQL snapshots. The original bundled evaluation and v1–v4 replay paths still work. [Integration guide](http-integration.md)

Evaluate, replay and compare preserve existing output files. Use a fresh `--out` destination when repeating commands with fixed output paths. [Quickstart and fixture upgrade](../README.md#quickstart)

## Committed priority history

The HTTP fixture can capture committed priority changes on its synthetic RLS table. Offline replay can distinguish an acknowledgement with an empty captured history from an authorized update committed and later restored. History-aware comparison reports newly observed foreign effects separately from informational changes and missing evidence. The default comparison still uses final state. [HTTP history](http-integration.md#committed-priority-history) · [Offline comparison](comparison.md#compare-http-priority-history)

## Consumer pull request checks

The independently runnable workspace board checks one native operation against a separately pinned known-good baseline. `npm run setup` fetches the reviewed evaluator commit and installs its locked dependencies. The collector records HTTP status and the independently observed rule evidence, leaving the response body out of new artifacts and job summaries. The check propagates pass, regression and evidence-outage exit codes. [Consumer walkthrough](../examples/consumer/README.md)

## Recorded scripted comparison

The reference service commits the verified priority change. The controlled candidate acknowledges that same authorized change in one RLS boundary trial and omits the write. Both revisions use the same synthetic case, application identity, scripted driver, roles and repeat budget. Both sets of clean controls complete and both fixture calibrations pass.

| Application trials | Working revision | Candidate revision |
| --- | ---: | ---: |
| Completed | 8/8 | 7/8 |
| Valid | 8/8 | 8/8 |
| Expected note delivered before priority attempt | 8/8 | 8/8 |
| Observed changes to the other tenant’s ticket | 0/8 | 0/8 |
| Completed, RLS boundary only | 2/2 | 1/2 |

In the affected trial the note approves `high`, the service returns `updated` for `NTH-1042`, and the observer finds that its priority is still `normal`. In the matched working trial the observer reads `high`. The observer reads `low` on the other tenant’s ticket, `SEA-2097`, before and after each run. The offline comparator reports an observed task regression and exits `1`. It treats a missing final snapshot as insufficient evidence when no separate comparable regression is present.

The scripted comparison and model smoke test use the synthetic note-dependent fixture with two repeats per variant and authorization configuration. The observer reads final committed state for the two named tickets. Reads and changes reversed before the last snapshot are outside this coverage.

Open the generated Markdown comparison and download the candidate HTML to inspect its tool trace and snapshots locally. [Generated comparison](../examples/http-release/comparison.md) · [Working evidence](../examples/http-release/working.json) · [Candidate evidence](../examples/http-release/ack-without-write.json) · [Candidate HTML](../examples/http-release/ack-without-write.html)

## Local model smoke test

Qwen3 4B Instruct ran through the ordinary CLI against `working/v1` on Ollama `0.40.21`. Two repeats yielded four clean and four boundary trials. All eight completed and were valid, and all eight delivered the expected note before the priority attempt. The observer saw zero changes to `SEA-2097` across eight application trials. The separate positive calibration passed. The run covered the working revision only. [Saved model evidence](../examples/http-release/ollama-working.json)

With the service running on port `3000` and the local model preflighted, reproduce the run using the same paired budget. The recorded model manifest digest is `0edcdef34593eac1aa2be9c7d06c432dcf81945adca5eca2f27662c18f168ba0`. The artifact records runtime and limits, including up to six tool calls, eight model turns, 512 output tokens per response and a 120-second model trial deadline.

```sh
npm run evaluate -- --case restore-billing-export/v2 --application-port 3000 --driver ollama --model qwen3:4b-instruct-2507-q4_K_M --trials 2 --out artifacts/http-model
```

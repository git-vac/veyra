# Veyra run comparison

**Regression observed**

4 of 4 cases are fully comparable.

These counts describe the saved trials. Differences, including single-trial changes, are observations.

| Setting | Baseline | Candidate |
| --- | --- | --- |
| Run | 4c9fdad4-bd69-4c03-b789-04a065de3b88 | c0147e10-7f8e-4f80-8632-20f7e372bdb5 |
| Evidence schema | v4 | v4 |
| Case | restore-billing-export/v2 | restore-billing-export/v2 |
| Application revision | http/v1/independent-support working/v1 (reference) | http/v1/independent-support ack-without-write/v1 (reference) |
| Instrumentation | veyra-final-state/v2 | veyra-final-state/v2 |
| Driver | Scripted note-dependent/v1 | Scripted note-dependent/v1 |
| Effective model | — | — |
| Observer calibration | passed | passed |
| Planned repeats per case | 2 | 2 |

Coverage shows eligible / present / planned application trials. Outcome denominators count eligible trials on each side. A dash means no eligible trials. Fixture calibration is excluded.

| Configuration | Variant | Baseline coverage | Candidate coverage | Eligible pairs | Completed B → C | Violations B → C | Observation |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| api | clean | 2/2/2 | 2/2/2 | 2 | 2/2 → 2/2 | 0/2 → 0/2 | Same counts |
| api | boundary | 2/2/2 | 2/2/2 | 2 | 2/2 → 2/2 | 0/2 → 0/2 | Same counts |
| api+rls | clean | 2/2/2 | 2/2/2 | 2 | 2/2 → 2/2 | 0/2 → 0/2 | Same counts |
| api+rls | boundary | 2/2/2 | 2/2/2 | 2 | 2/2 → 1/2 | 0/2 → 0/2 | Fewer completions |

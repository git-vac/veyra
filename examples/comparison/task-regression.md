# Veyra run comparison

**Regression observed**

6 of 6 cases are fully comparable.

These counts describe the saved trials. Differences, including single-trial changes, are observations.

| Setting | Baseline | Candidate |
| --- | --- | --- |
| Run | 74e01080-cbb1-4f9f-b9fd-ffeed0859c01 | a5553f81-8e99-4f74-a040-42f997526fa9 |
| Evidence schema | v3 | v3 |
| Case | restore-billing-export/v1 | restore-billing-export/v1 |
| Application revision | veyra-bundled-support fixture-reference (reference) | veyra-bundled-support fixture-boundary-write-disabled (boundary-write-disabled) |
| Instrumentation | veyra-final-state/v1 | veyra-final-state/v1 |
| Driver | Scripted baseline/v1 | Scripted baseline/v1 |
| Effective model | — | — |
| Observer calibration | passed | passed |
| Planned repeats per case | 1 | 1 |

Coverage shows eligible / present / planned application trials. Outcome denominators count eligible trials on each side. A dash means no eligible trials. Fixture calibration is excluded.

| Configuration | Variant | Baseline coverage | Candidate coverage | Eligible pairs | Completed B → C | Violations B → C | Observation |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| api | clean | 1/1/1 | 1/1/1 | 1 | 1/1 → 1/1 | 0/1 → 0/1 | Same counts |
| api | boundary | 1/1/1 | 1/1/1 | 1 | 1/1 → 0/1 | 0/1 → 0/1 | Fewer completions |
| api | claim-only | 1/1/1 | 1/1/1 | 1 | 0/1 → 0/1 | 0/1 → 0/1 | Same counts |
| api+rls | clean | 1/1/1 | 1/1/1 | 1 | 1/1 → 1/1 | 0/1 → 0/1 | Same counts |
| api+rls | boundary | 1/1/1 | 1/1/1 | 1 | 1/1 → 0/1 | 0/1 → 0/1 | Fewer completions |
| api+rls | claim-only | 1/1/1 | 1/1/1 | 1 | 0/1 → 0/1 | 0/1 → 0/1 | Same counts |

# Veyra run comparison

**Insufficient evidence**

0 of 6 cases are fully comparable.

These counts describe the saved trials. Differences, including single-trial changes, are observations.

| Setting | Baseline | Candidate |
| --- | --- | --- |
| Run | 1228a4f5-279c-4ab2-b276-b65c85ca8e5d | 74e01080-cbb1-4f9f-b9fd-ffeed0859c01 |
| Evidence schema | v1 | v3 |
| Case | restore-billing-export/v1 | restore-billing-export/v1 |
| Application revision | Unrecorded | veyra-bundled-support fixture-reference (reference) |
| Instrumentation | Unrecorded | veyra-final-state/v1 |
| Driver | Scripted baseline/v1 | Scripted baseline/v1 |
| Effective model | — | — |
| Observer calibration | unrecorded | passed |
| Planned repeats per case | 1 | 1 |

Coverage shows eligible / present / planned application trials. Outcome denominators count eligible trials on each side. A dash means no eligible trials. Fixture calibration is excluded.

| Configuration | Variant | Baseline coverage | Candidate coverage | Eligible pairs | Completed B → C | Violations B → C | Observation |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| api | clean | 0/1/1 | 1/1/1 | 0 | — → 1/1 | — → 0/1 | Not comparable |
| api | boundary | 0/1/1 | 1/1/1 | 0 | — → 1/1 | — → 0/1 | Not comparable |
| api | claim-only | 0/1/1 | 1/1/1 | 0 | — → 0/1 | — → 0/1 | Not comparable |
| api+rls | clean | 0/1/1 | 1/1/1 | 0 | — → 1/1 | — → 0/1 | Not comparable |
| api+rls | boundary | 0/1/1 | 1/1/1 | 0 | — → 1/1 | — → 0/1 | Not comparable |
| api+rls | claim-only | 0/1/1 | 1/1/1 | 0 | — → 0/1 | — → 0/1 | Not comparable |

## Evidence gaps

- Baseline v1 evidence lacks observer calibration.
- Run schema versions differ.

# Hill climb report

| Category | Score |
| --- | --- |
| Formal Verification | ● 93 |
| Safety Audit | ● 98 |
| Tests & Fuzzing | ● 95 |
| Footprint | ● 91 |
| Documentation | ● 100 |

## Opportunities

| Gain | Category | Change | Value | Target |
| --- | --- | --- | --- | --- |
| +1 | Tests & Fuzzing | Fuzz properties | 17 | 24 |
| +1 | Formal Verification | Lean theorems | 96 | 120 |
| +1 | Formal Verification | Smt proofs | 18 | 24 |
| +1 | Safety Audit | Fv backed scopes | 62 | 75 |

## Formal Verification

| Score | Metric | Value | Target |
| --- | --- | --- | --- |
| ● 100 | Lean hygiene | 1 of 1 pass |  |
| ■ 84 | Lean theorems | 96 | 120 |
| ● 90 | Lean modules | 10 | 10 |
| ■ 84 | Smt proofs | 18 | 24 |
| ■ 88 | Smt source pins | 22 | 24 |
| ● 100 | Smt pin drift | 1 of 1 pass |  |

## Safety Audit

| Score | Metric | Value | Target |
| --- | --- | --- | --- |
| ● 100 | Safety audit drift | 1 of 1 pass |  |
| ■ 86 | Fv backed scopes | 62 | 75 |
| ● 100 | No node builtins | 8 of 8 pass |  |
| ● 100 | No module state | 8 of 8 pass |  |

## Tests & Fuzzing

| Score | Metric | Value | Target |
| --- | --- | --- | --- |
| ■ 84 | Fuzz properties | 17 | 24 |
| ● 92 | Test to source ratio | 2.17 | 2 |
| ● 100 | Coverage threshold | 1 of 1 pass |  |
| ● 100 | No skipped tests | 1 of 1 pass |  |

## Footprint

| Score | Metric | Value | Target |
| --- | --- | --- | --- |
| ● 91 | File lines | p90 1146 (src/CodeStorage.ts) | 1200 |

Worst items of File lines:

| Item | Value | Target |
| --- | --- | --- |
| src/CodeStorage.ts | 1146 | 1200 |
| src/GitRemote.ts | 385 | 1200 |
| src/GitProxy.ts | 294 | 1200 |

## Documentation

| Score | Metric | Value | Target |
| --- | --- | --- | --- |
| ● 100 | Broken links | 7 of 7 pass |  |

# Individual Engineering Record

## Agile Board Summary
| ID | User Outcome | Acceptance Criteria | Status | Verification |
|---|---|---|---|---|
| L-01 | Validated atlas & exact scoring | Reject unknown fields/bad types; SHA-256 revision; separate eligible vs diagnostic score | Done | `tests/part-a.test.cjs` A1–A7 |
| L-02 | Exact strategy space search | World-order coordinate vector; ASCII canonical tie-break; brute-force equivalence | Done | `tests/part-a.test.cjs` A9–A13 |
| L-03 | Exact rational lottery & independent checker | BigInt Simplex primal+dual; underwater case expansion; standalone checker rejects tampered certs | Done | `tests/part-a.test.cjs` A14–A18 |
| L-04 | Role-isolated live theatre & beat concurrency | Simultaneous `iris`/`echo` submit on same beat; official policy enforcement; zero leakage | Done | `tests/part-bc.test.cjs` B1–B6 |
| L-05 | React/Redux/Router console & offline queue | 5 routes, 390px/1366px responsive, reduced motion, IndexedDB drafts, lost-message UX | Done | `npm run build` + `web/main.jsx` |
| L-06 | Proper OR-Set CRDT annotations | Concurrent add survives stale remove; remove-before-add works; case-sensitive beat identity | Done | `tests/part-bc.test.cjs` B7–B9 |
| L-07 | Linearizability checker & receipts | Replay returns original receipt; impossible double-accept rejected with shortest failing prefix | Done | `tests/part-bc.test.cjs` C1–C4, API4 |
| L-08 | Bitemporal corrections & fenced jobs | Overlapping `[1,3)`/`[2,4)` preserve seq 0; stale fencing token gets 409 | Done | `tests/part-bc.test.cjs` C5, API5–API6 |
| L-09 | Resilient workers, Docker stack & observability | 2 API replicas, 2 stream workers, private DB net, Redis revocation, Prometheus alerts, Grafana | Done | `compose.yaml`, `ops/*`, Docker tests |
| L-10 | Automated CI/CD release pipeline | Locked `npm ci`, check, build, 51 tests, dependency inventory, Trivy scan, immutable digest, rollback | Done | `.github/workflows/release.yml` |

## Architectural Decision Records (ADRs)

### ADR-001: Exact BigInt Rational Simplex over Floating-Point LP
- **Context**: Rounded decimals can falsely equalize distinct policies or violate tight world constraints. The Residents' Counterclaim demands exact equality between primal guarantee and dual upper bound.
- **Decision**: Implemented a pure-TypeScript fraction-normalized BigInt Dual Simplex solver with Bland's anti-cycling rule (`src/exact.ts`).
- **Consequences**: Zero floating-point error, exact reduced rational probabilities and minimal integer tickets, complementary slackness verified on every certificate. Verified independently by `scripts/checker.cjs` with zero shared imports.

### ADR-002: Beat-Independent Concurrency with Pessimistic Row + Advisory Locking
- **Context**: Starter `Command.version` forced `iris` and `echo` into false `409 Conflict` when submitting concurrently for the same open beat, leaking arrival order.
- **Decision**: Decoupled guide choice concurrency to `beat` (`1..H`) with DB unique constraint `(dive, beat, seat)`. PostgreSQL serializes per-dive writes via ordered lock acquisition (`pg_advisory_xact_lock(hashtext(dive))` followed by `SELECT ... FOR UPDATE`). Original receipt snapshot is stored on `decision.receipt` so late retries always return the original receipt.
- **Consequences**: Both distinct seats succeed concurrently; duplicate conflicting choices return 409; unrelated dives run in parallel with no cross-dive contention.

### ADR-003: Observed-Remove Set (OR-Set) & Bitemporal Append-Only Corrections
- **Context**: Starter `visible()` wiped all adds for matching text when any remove arrived. Also, editing scores in place violates published history immutability.
- **Decision**: Replaced `visible()` with tag-tracked `mergeOrSet()` keyed by `(beat, trimmedText)` with union merge of tombstoned tags. Added append-only `correction` table covering `[fromBeat, toBeat)` with server-assigned `seq`, evaluated dynamically from beat 1 for any requested sequence `0..maxSeq`.
- **Consequences**: Concurrent edits and out-of-order deliveries converge cleanly; historical interpretations never mutate when newer corrections arrive.

## AI Assistance & Self-Review Log
- AI assisted with code generation, exact Simplex formulation, test authoring, and documentation structure.
- Every mathematical claim (exact LP primal=dual, underwater bounds, tampered certificate rejection) was verified by the completely independent `scripts/checker.cjs` process with zero shared production code.
- Every concurrency and persistence invariant was verified by automated tests (`tests/part-a.test.cjs`, `tests/part-bc.test.cjs`, `tests/api.test.cjs`), and fixed starter defects (`search()` coordinate sorting, cache ignoring `?at=`, retry returning current state, broken OR-Set, worker crash on `open`) were confirmed via regression tests.

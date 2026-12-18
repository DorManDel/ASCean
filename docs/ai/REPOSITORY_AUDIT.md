# Source audit | 2026-12-18
GitHub ref comparisons, PR changed-path lists, selected branch docs and head CI checked; not a fresh runtime test, entire-tree checkout or deployed-site verification.
main and development identical: 6691e4b87f42129e68d83aa73000923d78eb9c74. Merged #2 design and #3 static site; no root package.json or CLAUDE.md on main before this proposal. ASCuarium is legacy.
| PR | Head at audit | Scope |
|---|---|---|
| #1 | 5d1daa8fe83cd79749447e2bc001458fe221248e | competing old M0, draft, reported not mergeable |
| #4 | 79318a320a7f54223481451f4adcbe8c10e7e1af | hub, toy genetics, archives draft |
| #6 | e41f2dbac94d794e1bdd9a52b599ed9ca67fe637 | TS World foundation draft |
| #7 | 355ed6011edfb009fd28fbeba16bc3d784bcdbbe | Living Ocean V1 draft, shared causal fish/food, limited vision, steering/current/contact, recorder/replay |
| #8 | 839310de923686d972377a003eb99fb01f6bc82d | E-001-E-004 accepted design, draft |
| #9 | 2fb5b0a7caa8c9d20c897e76419e94a1f3b083a5 | closed unmerged; rejected schematic anatomy replacement |
| #10 | 6a69c070b9b565f780dd1fa94de2b9a2dc7fea16 | restored editor, stacked on #8 |
| #11 | b8c738bd6ed4221d65604c707b40d5add69cba76 | DeepGlass layout contract/tokens, stacked on #10 |
| #12 | 0fd5e7e2b5376605440ed0416e05ba88b4c38abe | V2.3 Atlas Data/Memory approved UI, draft |
| #13 | 530b6159ffb79683d7f06770eb54edbc78259455 | icon review/licenses, stacked on #11 |
CI head workflows checked for #6/7/8/10/11/12/13: all returned completed success. Combined integration not tested. #7 is 2 commits ahead of #6 (zero behind). #4 and #8 diverge from #7. #7 docs/LIVING_V1_EVIDENCE.md reports 34 passing tests, successful build/smoke and deterministic food replay on earlier source. Rerun on selected current ref. Synthetic species, no digestion/growth/calibrated anatomy.
## Proposed next
Reconcile #1/#4/#6 for unique features; consider #7 as integration base after approval, bring #8 decisions and #10-13/#12 preservation changes carefully, never blindly merge overlapping paths. Keep branches untouched until reviewed. #11 says exact frozen v0.8 source is not in repo, verify supplied hash before migration. Inventory newer anatomy/motion/blueprint/coral/perf/behavior assets by name, byte hash, version and license before import; no claim absent from every branch. Preserve old routes and source. No production changes now.
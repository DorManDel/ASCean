# Execution protocol | proposal
Dor approves product behavior and release; Claude can autonomously implement approved bounded tasks, Codex independently reviews or owns disjoint tasks. ChatGPT helps research, visual explanation and reviews. Research Factory provides curated evidence; PCM is private curated context; future Ops office may assign leased work items via Git refs/PRs and checkpoints, not assumed live chat sync. One writer per worktree/task, no cross-repo updates without approval.
## Work sequence
R0: read-only refs/CI/overlap inventory, rerun tests, artifact audit, recommend integration base. R1: owner-approved integrated living foundation, preserve routes, UI and replay; test parity. R2: approved E-001-E-004 identity/storage/Field Dictionary migration, stale-handle tests, then proposed E-005 blueprint resolver (rock/buoy/zebrafish configured fixtures; scope approval). R3+: locomotion/forces, spatial query, sensors/steering/contact, water/habitat/coral, digestion/energy/waste, growth/reproduction/genome/anatomy, memory/learning. Reorder with owner.
## Six-stage mechanic contract
1. Science: species/stage, claim, source/uncertainty, observable expected behavior and baseline.
2. Architecture: data-flow/UML, inputs/outputs, owner, update order, alternatives and dependencies.
3. Fields: stable IDs, types, units/ranges, owners/defaults/provenance, tiers and schema version.
4. Memory and complexity: actual baseline vs theoretical cost, overflow policies and precision.
5. Implementation and visual lab: pure shared logic and fixtures, meaningful live A/B or step controls, labels, brief English What/How/Why, real source excerpt/path, data/field flow, phone-friendly. No separate simulation logic. Preserve accepted UI.
6. Validation/checkpoint: unit/oracle tests, replay, snapshot migration, mobile/desktop screenshots, measured perf, caveats, independent review, owner approval, integration and release verification.
Example: food -> sense -> steer -> motion -> contact -> gut transfer. Show actual observation and ledger; truth evaluator-only; ingestion is not digestion.
## Engineering
English code and comments; meaningful names, small pure functions, strict types, single source constants/units/schema, explicit dependencies and ownership, composition. Simplest implementation; avoid speculative abstractions/new dependencies, premature optimization and manager classes. Comments explain why/invariants. Baseline vs new with actual measurements. Preserve UI/rig and version formats. Stop only on genuine blockers/conflicting decisions/failed gates; propose alternatives once.
## Checkpoint
Task ID, goal, owner/implementer/reviewer, allowed/excluded paths, base SHA, decision IDs, acceptance tests, branch/PR/head, actual commands/results, device/measurements (unknown if absent), findings, blockers, status, next task, release/rollback. No raw transcripts, secrets, private registry or guessed time/tokens in public repo.
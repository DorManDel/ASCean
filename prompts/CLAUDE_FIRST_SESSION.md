# ASCean | first Claude work item: R1 Living Ocean
Status: owner-approved role and product goal (2026-12-18). This is a bounded work item, not approval to merge or deploy.

Dor selected Claude as an autonomous developer on an isolated branch, with owner approval before merge. First product target: a minimal living ocean with World, movement, food, sensors and deterministic Replay. Reuse existing implementation.

## A. Reconcile before writing
Read AGENTS.md, CLAUDE.md, docs/ai/START_HERE.md, docs/ai/REPOSITORY_AUDIT.md, docs/ai/EXECUTION_PROTOCOL.md, and this file on docs/claude-onboarding-r01. Read the relevant source/decision docs on the actual engine branch. Refresh refs/CI and compare #7 with #6/#4/#1; check #8 design and #10–13/#12 UI/reference preservation. Pin base SHA. Inspect current source, dependencies, fixtures, tests and branch-local instructions. Use /ascean-reconcile. Do not redo working code or merge/rebase existing branches.

## B. Bounded implementation authorization
If audit confirms #7 or a newer demonstrably equivalent candidate is a suitable base, create a NEW task branch (suggest feature/claude-living-ocean-r1) from that pinned candidate; do not modify its source branch or the onboarding branch. Preserve onboarding context via git show from the docs branch or a read-only worktree. If the name already exists, inspect its state and use a unique branch; never overwrite it.
Within this isolated task branch, run existing typecheck/test/build/smoke/replay, identify genuine defects and implement only minimal fixes needed for the acceptance criteria. No broad branch integration, breaking identity/schema migration, new biological model or UI replacement. If a material architecture decision, ambiguous base or destructive change is required, pause with a concise evidence-backed recommendation; otherwise work autonomously through checks. Open a draft PR against the selected integration candidate (not main); report its exact base and why. Owner separately approves any cross-branch integration, merge or deployment.

## Acceptance
- One authoritative deterministic World and shared modules used by both Ocean and Lab.
- Existing movement, limited local perception, food-to-gut transfer and material bookkeeping preserved. No claims of calibrated biology, digestion or complete ecology.
- Pause/step and deterministic replay using the same fixture seed, model version and recorded input; document exact assertions and known limits.
- Verify existing controls/routes, responsive smoke at desktop and mobile viewport, actual errors and test commands; do not invent measurements.
- Preserve original anatomy/UI/DeepGlass and reference assets; do not silently import archives or change their approval status.
- Simple English code/comments, pure functions where useful, clear model/state ownership; no speculative abstraction.
- Use /ascean-mechanic for changes, /ascean-review before handoff and /ascean-handoff at finish.
- Return branch, base/head/PR, tests and outcomes, blockers, actual changed paths and three next work items. If baseline already meets these gates, do not manufacture code changes: return evidence and a proposed next task/PR only.

## Artifact references to locate when relevant
Owner-held reference files include ASCean_DeepGlass_Baseline_v1.zip, ASCean_Anatomy_v010_Tablet_Review.html, ASCean_Atlas_V2_3_Approved_Review.zip, ASCean_GenericBlueprint_V1.zip, ASCean_Next_Sprint_Generic_Entity_Blueprint_Handoff.md, ASCean_Living_V1_SideView_Review.zip, ASCean_Species_Genome_v0.8.zip, ASCean_Coral_Algae_Review_Pack.zip, ASCean_Motion_Glyph_Workbench_M1_3.zip, ASCean_Observation_Adapter_Starter_M1_4.zip, ASCean_E005_Architecture_and_Physics_Lab_v0.1.zip, ASCean_Behavioral_Systems_Blueprint_v0.1.md. These are discovery pointers, not evidence of integration or access. Ask only for an artifact actually needed; never copy private files into public Git automatically.

## Boundaries
No push to main or development, merge, deploy, branch deletion, changes to other repos, or spending/permission expansion. Do not assume PCM/office connectivity. Keep the owner in the loop with compact evidence checkpoints, not repeated approvals for routine work inside scope.
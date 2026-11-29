# Add Kanban agent management: tasks

Plan ID: `add-kanban-agent-management`. Scope and acceptance criteria are in [proposal](proposal.md), [spec delta](specs/kanban-agent-management/spec.md), and [design](design.md).

Use the specialist delegation and skill workflow in [AGENTS.md](../../../AGENTS.md). Apply `codebase-design` and `tdd` at the seams in design §6: one failing behavioral test, the smallest passing change, then regression checks. Keep task numbers stable; `Depends on` lists required predecessors.

## 1. Verify the host contract

- [ ] 1.1 Verify required scope/revocation, authoritative store, durable admission, scoped Start/Stop, exact selected options, structured result publication/read, and closed-board reconciliation with repeatable live evidence. Depends on: no task; owner approved Apply. Record each supported version and verify optional fallbacks separately for Resume, streaming, final answers and agent worktree creation. Complete only when live evidence for every core contract is accepted; a read-only source review does not pass the gate.

  **Blocked handoff (independent review):** On OpenChamber `2.8.2-canary.20261129.35` + OpenCode `2.4.2`, the SQLite WAL test with Bun `1.4.5` and Node `26.13.1` passed: the committed view was visible across processes, and killing the writer rolled back its uncommitted transaction. Isolated host HTTP checks did not start because loopback setup returned `Operation not permitted`. Source review did not establish live caller/installation grant at the point of effect, fencing of legacy writers, exact turn identity for Stop/recovery, or an end-to-end live demonstration of substantive result publication and read. These capabilities remain unverified; the evidence does not establish that they are absent. Owner approved isolated core development in parallel with independent runtime verification; the live verification gate remains active.

## 2. Shared card state

- [x] 2.1 Set up the isolated SQLite core store. Depends on: no task. Verify initialize, close and reopen through the shared command/query seam with a temporary file and no active store access.
- [ ] 2.2 Implement persisted editable launch drafts, list/detail and scoped CRUD, movement, revisions and operation receipts through the shared command module. Depends on: 2.1. Test draft create/edit/reopen without launch, foreign list/detail, stale concurrent writes, lost acknowledgement, payload mismatch, card-only deletion and orphan dismissal; document operation outcomes and retry rules.
- [ ] 2.3 Add transactional graph validation and derived readiness. Depends on: 2.2. Test authorized same-installation cross-project edges, graph-wide cycle races, denied and revoked access, hidden endpoint/path redaction, project transfer protection, missing prerequisites and reopening. Document how to resolve authorized blockers.
- [ ] 2.4 Migrate the active store and fence old writers. Depends on: 1.1, 2.3. Test interrupted import and rollback, old clients, malformed rows and preservation of card IDs, rank, links, preferences and orphan metadata. Document recovery and the manual fallback.

## 3. Schedule and control attempts

- [ ] 3.1 Implement runtime capability discovery and explicit durable admission using persisted drafts. Depends on: 1.1, 2.3. Test edits preserving admitted snapshots, exact option validation, unique reservations, capacity, per-card batch outcomes and independent parallel starts. Document launch options and limits.
- [ ] 3.2 Implement scoped Start, prompt admission and Stop, plus tool Resume only where safe. Depends on: 3.1. Test stop without deletion, waiting and concurrent asks, Open Chat fallback, grant loss before an effect, exact admission snapshot, restart or timeout and no blind replay. Document uncertain state and recovery.
- [ ] 3.3 Add structured attempt publication/read and explicit reviewer acceptance. Depends on: 3.2. Test bounded attributed outcome, changes/artifacts, verification and limitations, authorized orchestrator read, missing reports despite terminal status, provenance for optional scoped final answers, executor self-acceptance refusal and explicit reviewer acceptance.

## 4. Connect native tools and the board

- [ ] 4.1 Wire the managed companion and board/rail adapters to shared commands and queries. Depends on: 2.4, 3.3. Test actual OpenCode allow/ask/deny, no repeated board prompt for allow, installation and project isolation, stale tool calls after revocation, view parity, and legacy drag/drop, branch selection and Open Chat. Document opt-in and granted operations.
- [ ] 4.2 Add background session reconciliation and revision-based refresh. Depends on: 4.1. Test events or verified bounded service-side fallback with no window open, dropped/out-of-order updates, reconnect, restart, runtime switch, archive and deletion with coverage checks, manual Done and attention markers, and no duplicate adoption.

## 5. Local workflow and acceptance

- [x] 5.1 Update project-local `AGENTS.md` after separate owner approval. Depends on: no task. Verified the OpenSpec 2.2.0 workflow, owner approval gates, the project's commands and doc paths, and the stage-specific Agency delegation and Matt skill references. Adaptation is local guidance; no upstream files were vendored.
- [ ] 5.2 Run `npm run check` and the host integration scenario: dispatch independent cards concurrently, read attributed reports with the board closed, accept as reviewer, and explicitly dispatch a cross-project dependent card. Depends on: 4.2. Obtain the read-only specialist reviews required by AGENTS.md; include a revoked prerequisite that blocks admission without data disclosure. Report evidence and remaining gaps to the owner.

## Workflow follow-up

- Owner approved isolated core development in parallel with independent runtime verification. Before 1.1 passes, exercise only the shared core on temporary data; do not connect the board, native tools, sessions or active store.
- After implementation and verification, obtain a separate explicit owner confirmation before archive or syncing the change into the main specs for archive.

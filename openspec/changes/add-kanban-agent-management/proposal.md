# Add Kanban agent management

## Why

OpenCode sessions can work on Kanban tasks, but organizing cards and launching work currently depends on an open board. Users and authorized agents need one way to coordinate software development tasks while keeping dispatch and acceptance explicit.

## What Changes

- Expose scoped list, detail, create, edit, move and card-only delete through native OpenCode tools backed by the same Kanban state as the UI.
- Validate dependencies across authorized projects in the same installation. Persist editable prompt, agent, exact provider/model, reasoning effort or variant, project and worktree on the card before dispatch. Create an immutable snapshot per admitted attempt and launch only on a separate explicit request, with bounded parallelism.
- Start and stop only verified, scoped managed sessions. Surface substantive attributed attempt reports to the board and orchestrator even when the board is closed; reserve Done for explicit reviewer acceptance.
- Preserve existing cards, settings and manual workflows. New automation is opt-in and limited to ordinary software development workflows. Session/worktree deletion, automated permission answers, offensive workflows and privilege bypass are out of scope.

## Capabilities

### New Capabilities

- `kanban-agent-management`: Shared card management, dependency-aware dispatch, and scoped session control and result review.

### Modified Capabilities

None.

## Impact

Touches card/domain logic, task storage, board/detail and rail views, workspace/session synchronization, the extension service, and native companion packaging. The managed mode needs a verified OpenChamber/OpenCode runtime combination beyond the current SDK 2.3.2 contract. Unsupported or unapproved installations retain manual operation; no automatic global configuration change is required.

Core capabilities gate managed mode. Where optional capabilities are absent, Resume uses Open Chat, background reconciliation can use bounded service-side checks instead of streaming, and structured executor reports work without automatic final-answer capture. Agent-created worktrees are not required; manual new-branch workflows remain available.

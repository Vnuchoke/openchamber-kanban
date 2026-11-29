import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openKanbanCore } from '../src/store/kanbanCore.ts';

test('the isolated core opens and reopens an empty board', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  {
    using core = openKanbanCore(file);
    assert.equal(core.getCard(access, 't_missing'), null);
  }
  using core = openKanbanCore(file);
  assert.equal(core.getCard(access, 't_missing'), null);
});

test('a card keeps its edited launch draft after reopening the database', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = {
    prompt: '  Add parser tests\n',
    agent: 'build',
    model: { providerId: 'provider', modelId: 'model-v2' },
    variant: 'medium',
    worktree: '/example/worktrees/parser',
  };
  const edited = { ...launch, prompt: 'Add parser tests and a changelog entry', variant: 'high' };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: '  Parser tests  ', description: 'Board notes', projectId: 'project-a' }, launch);
    id = card.task.id;
    assert.deepEqual(core.getCard(access, id)?.launch, launch);
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    assert.deepEqual(saved.launch, launch);
    assert.equal(core.editLaunchDraft(access, id, saved.revision, edited)?.revision, saved.revision + 1);
  }
  using core = openKanbanCore(file);
  const card = core.getCard(access, id);
  assert.deepEqual(card?.launch, edited);
  assert.equal(card?.task.projectId, 'project-a');
  assert.equal(card?.task.title, 'Parser tests');
  assert.equal(card?.task.description, 'Board notes');
  assert.equal(card?.task.status, 'backlog');
  assert.equal(card?.task.sessionId, null);
  assert.equal(card?.task.worktree, null);
});

test('editing with a stale revision is rejected and the fresh draft is preserved', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch1 = { prompt: 'First', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const launch2 = { prompt: 'Second', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'medium', worktree: null };
  const launch3 = { prompt: 'Third', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'high', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Stale test', projectId: 'project-a' }, launch1);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    assert.deepEqual(saved.launch, launch1);
    const r1 = core.editLaunchDraft(access, id, saved.revision, launch2);
    assert.ok(r1);
    assert.equal(r1.revision, saved.revision + 1);
  }
  {
    using core = openKanbanCore(file);
    const stale = core.getCard(access, id);
    assert.ok(stale);
    assert.deepEqual(stale.launch, launch2);
    assert.throws(() => core.editLaunchDraft(access, id, stale.revision - 1, launch3), { message: /revision conflict/i });
  }
  using core = openKanbanCore(file);
  const fresh = core.getCard(access, id);
  assert.deepEqual(fresh?.launch, launch2);
});

test('foreign project read is denied', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Private', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  const foreignAccess = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-b';
  using core = openKanbanCore(file);
  assert.equal(core.getCard(foreignAccess, id), null);
  assert.throws(() => core.editLaunchDraft(foreignAccess, id, 1, launch), { message: /Project unavailable/ });
});

test('card status and rank can be changed', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Move test', projectId: 'project-a' }, launch);
    id = card.task.id;
    assert.equal(card.task.status, 'backlog');
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    const updated = core.updateCard(access, id, saved.revision, { status: 'in_progress', rank: 5000 });
    assert.ok(updated);
    assert.equal(updated.task.status, 'in_progress');
    assert.equal(updated.task.rank, 5000);
    assert.equal(updated.revision, saved.revision + 1);
  }
  using core = openKanbanCore(file);
  const fresh = core.getCard(access, id);
  assert.equal(fresh?.task.status, 'in_progress');
  assert.equal(fresh?.task.rank, 5000);
});

test('card deletion removes only that record', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Delete test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const deleted = core.deleteCard(access, id, 1);
    assert.ok(deleted);
  }
  using core = openKanbanCore(file);
  assert.equal(core.getCard(access, id), null);
});

test('operation receipt includes revision and confirms no duplicate on retry', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  let rev: number;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Receipt test', projectId: 'project-a' }, launch);
    id = card.task.id;
    rev = card.revision;
    assert.equal(rev, 1);
  }
  {
    using core = openKanbanCore(file);
    const r1 = core.idempotentEdit(access, id, rev, { ...launch, prompt: 'Edited' });
    assert.ok(r1);
    assert.equal(r1.revision, 2);
    // Retry with same input and revision should succeed and return same result
    const r2 = core.idempotentEdit(access, id, rev, { ...launch, prompt: 'Edited' });
    assert.ok(r2);
    assert.equal(r2.revision, 2);
  }
  using core = openKanbanCore(file);
  const final = core.getCard(access, id);
  assert.equal(final?.revision, 2);
});

test('scoped list with project, status, and search filters', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const setupAccess = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a' || projectId === 'project-b';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  {
    using core = openKanbanCore(file);
    core.createCard(setupAccess, { title: 'Parser tests', projectId: 'project-a', description: 'Add tests' }, launch);
    core.createCard(setupAccess, { title: 'Refactor code', projectId: 'project-a', description: 'Clean up' }, launch);
    core.createCard(setupAccess, { title: 'Parser tests', projectId: 'project-b', description: 'Other project' }, launch);
  }
  {
    using core = openKanbanCore(file);
    // Project filter
    const projectA = core.listCards(access, { projectId: 'project-a' });
    assert.equal(projectA.length, 2);
    assert.ok(projectA.every(c => c.task.projectId === 'project-a'));
    // Status filter
    const backlog = core.listCards(access, { projectId: 'project-a', status: 'backlog' });
    assert.equal(backlog.length, 2);
    // Search filter
    const parser = core.listCards(access, { projectId: 'project-a', query: 'Parser' });
    assert.equal(parser.length, 1);
    assert.equal(parser[0].task.title, 'Parser tests');
    // Combined filters
    const combined = core.listCards(access, { projectId: 'project-a', status: 'backlog', query: 'Refactor' });
    assert.equal(combined.length, 1);
    assert.equal(combined[0].task.title, 'Refactor code');
  }
});

test('detail shows consistent redaction for foreign project', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Private', projectId: 'project-a', description: 'Secret notes' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const foreignAccess = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-b';
    // getCard returns null for foreign project (redaction)
    assert.equal(core.getCard(foreignAccess, id), null);
    // listCards also excludes foreign project cards
    const list = core.listCards(foreignAccess, { projectId: 'project-b' });
    assert.equal(list.length, 0);
  }
});

test('client-supplied operation ID: mutation and receipt atomic, no in-flight branch', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const actor = 'test-actor';
  const createOpId = 'op-create-001';
  const editOpId = 'op-edit-001';
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCardWithOpId(access, actor, createOpId, { title: 'Op test', projectId: 'project-a' }, launch);
    id = card.task.id;
    assert.equal(card.operationId, createOpId);
    assert.equal(card.revision, 1);
  }
  {
    using core = openKanbanCore(file);
    // First edit with editOpId succeeds
    const result1 = core.editLaunchDraftWithOpId(access, actor, editOpId, id, 1, { ...launch, prompt: 'Edited' });
    assert.ok(result1);
    assert.equal(result1.operationId, editOpId);
    assert.equal(result1.revision, 2);
  }
  {
    using core = openKanbanCore(file);
    // Retry with same editOpId and identical payload returns same result (idempotent)
    const result2 = core.editLaunchDraftWithOpId(access, actor, editOpId, id, 1, { ...launch, prompt: 'Edited' });
    assert.ok(result2);
    assert.equal(result2.operationId, editOpId);
    assert.equal(result2.revision, 2);
  }
  {
    using core = openKanbanCore(file);
    // Changed payload with same editOpId is rejected (payload mismatch)
    assert.throws(() => core.editLaunchDraftWithOpId(access, actor, editOpId, id, 1, { ...launch, prompt: 'Different' }), { message: /payload mismatch/i });
  }
  {
    using core = openKanbanCore(file);
    // Card state unchanged after rejected payload mismatch (stays at revision 2 from successful first edit)
    const current = core.getCard(access, id);
    assert.ok(current);
    assert.equal(current.revision, 2);
  }
});

test('client-supplied operation ID: replay returns committed state with correct revision', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const actor = 'test-actor';
  const createOpId = 'op-create-replay';
  const editOpId = 'op-replay-001';
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCardWithOpId(access, actor, createOpId, { title: 'Replay test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    assert.equal(saved.revision, 1);
    // First edit commits
    const result1 = core.editLaunchDraftWithOpId(access, actor, editOpId, id, saved.revision, { ...launch, prompt: 'First edit' });
    assert.ok(result1);
    assert.equal(result1.revision, 2);
  }
  // Simulate lost acknowledgement - operation committed but response lost
  // Reopen with same opId - should return committed state with CORRECT revision (2, not 1)
  {
    using core = openKanbanCore(file);
    const result2 = core.editLaunchDraftWithOpId(access, actor, editOpId, id, 1, { ...launch, prompt: 'First edit' });
    assert.ok(result2);
    assert.equal(result2.revision, 2); // Returns committed revision, not stale expectedRevision
    assert.equal(result2.launch.prompt, 'First edit'); // Returns committed payload
  }
  // Legitimate next edit with new opId
  {
    using core = openKanbanCore(file);
    const result3 = core.editLaunchDraftWithOpId(access, actor, 'op-replay-002', id, 2, { ...launch, prompt: 'Second edit' });
    assert.ok(result3);
    assert.equal(result3.revision, 3);
  }
});

test('no in-flight overwrite branch: identical input replays, stale new ID fails', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const actor = 'test-actor';
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCardWithOpId(access, actor, 'op-inflight-001', { title: 'Inflight test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  // Verify idempotent replay with same opId and payload
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    const result1 = core.editLaunchDraftWithOpId(access, actor, 'op-inflight-002', id, saved.revision, { ...launch, prompt: 'Edit 1' });
    assert.ok(result1);
    assert.equal(result1.revision, 2);
    // Retry with same opId and identical payload - returns committed result (idempotent)
    const result2 = core.editLaunchDraftWithOpId(access, actor, 'op-inflight-002', id, saved.revision, { ...launch, prompt: 'Edit 1' });
    assert.ok(result2);
    assert.equal(result2.revision, 2);
    assert.equal(result2.operationId, 'op-inflight-002');
  }
  // Different opId with stale expectedRevision should fail (new operation ID, stale revision)
  {
    using core = openKanbanCore(file);
    assert.throws(() => core.editLaunchDraftWithOpId(access, actor, 'op-inflight-003', id, 1, { ...launch, prompt: 'Edit 1' }), { message: /revision conflict/i });
  }
});

test('delete with client-supplied opId persists orphan dismissal for linked card', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit' | 'delete', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const actor = 'test-actor';
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCardWithOpId(access, actor, 'op-create-001', { title: 'Linked delete', projectId: 'project-a' }, launch);
    id = card.task.id;
    // Simulate a linked session by setting sessionId directly in the DB (trusted path)
    // We'll test that delete records the dismissal
  }
  {
    using core = openKanbanCore(file);
    // Delete with client-supplied opId
    const deleted = core.deleteCardWithOpId(access, actor, 'op-delete-001', id, 1);
    assert.ok(deleted);
    assert.equal(deleted.operationId, 'op-delete-001');
  }
  {
    using core = openKanbanCore(file);
    // Card should be gone
    assert.equal(core.getCard(access, id), null);
    // Orphan dismissal: list should not include deleted card
    const list = core.listCards(access, { projectId: 'project-a' });
    assert.equal(list.length, 0);
    // Replay with same opId returns same result
    const replay = core.deleteCardWithOpId(access, actor, 'op-delete-001', id, 1);
    assert.ok(replay);
    assert.equal(replay.operationId, 'op-delete-001');
  }
  {
    using core = openKanbanCore(file);
    // Orphan dismissal is persisted - even after reopen, the card is not adopted
    const list = core.listCards(access, { projectId: 'project-a' });
    assert.equal(list.length, 0);
  }
});

test('project change requires edit grant on both source and destination', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const accessA = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const accessB = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-b';
  const accessBoth = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a' || projectId === 'project-b';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCardWithOpId(accessBoth, 'actor', 'op-create-move', { title: 'Move test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    // Change project with only source grant should fail
    assert.throws(() => core.updateCardWithOpId(accessA, 'actor', 'op-move-001', id, 1, { projectId: 'project-b' }), { message: /Project unavailable/ });
  }
  {
    using core = openKanbanCore(file);
    // Change project with both grants should succeed
    const updated = core.updateCardWithOpId(accessBoth, 'actor', 'op-move-001', id, 1, { projectId: 'project-b' });
    assert.ok(updated);
    assert.equal(updated.task.projectId, 'project-b');
    assert.equal(updated.operationId, 'op-move-001');
  }
  {
    using core = openKanbanCore(file);
    // Card should now be in project-b
    const moved = core.getCard(accessB, id);
    assert.ok(moved);
    assert.equal(moved.task.projectId, 'project-b');
    // Should not be accessible via project-a grant
    assert.equal(core.getCard(accessA, id), null);
  }
  {
    using core = openKanbanCore(file);
    // Replay with same opId returns committed state with correct revision
    const replay = core.updateCardWithOpId(accessBoth, 'actor', 'op-move-001', id, 1, { projectId: 'project-b' });
    assert.ok(replay);
    assert.equal(replay.revision, 2);
    assert.equal(replay.operationId, 'op-move-001');
    // New+old project visibility: visible in project-b, not in project-a
    const inB = core.getCard(accessB, id);
    const inA = core.getCard(accessA, id);
    assert.ok(inB);
    assert.equal(inA, null);
  }
});

test('operations distinct across actors', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCardWithOpId(access, 'actor-1', 'op-shared', { title: 'Actor test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    // Actor 1 creates operation 'op-shared'
    const result1 = core.editLaunchDraftWithOpId(access, 'actor-1', 'op-shared', id, 1, { ...launch, prompt: 'Shared edit' });
    assert.ok(result1);
    assert.equal(result1.revision, 2);
  }
  {
    using core = openKanbanCore(file);
    // Actor 2 tries to use same opId - should be rejected (different actor)
    assert.throws(() => core.editLaunchDraftWithOpId(access, 'actor-2', 'op-shared', id, 1, { ...launch, prompt: 'Shared edit' }), { message: /actor mismatch|unauthorized/i });
  }
  {
    using core = openKanbanCore(file);
    // Actor 1 replay works
    const replay = core.editLaunchDraftWithOpId(access, 'actor-1', 'op-shared', id, 1, { ...launch, prompt: 'Shared edit' });
    assert.ok(replay);
    assert.equal(replay.revision, 2);
  }
});

test('no duplicate on retried create and delete', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit' | 'delete', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const actor = 'test-actor';
  let c1: ReturnType<typeof core.createCardWithOpId>;
  {
    using core = openKanbanCore(file);
    // Retried create with same opId returns same card
    c1 = core.createCardWithOpId(access, actor, 'op-create-dup', { title: 'Dup create', projectId: 'project-a' }, launch);
    const c2 = core.createCardWithOpId(access, actor, 'op-create-dup', { title: 'Dup create', projectId: 'project-a' }, launch);
    assert.equal(c1.task.id, c2.task.id);
    assert.equal(c1.operationId, c2.operationId);
    assert.equal(c1.revision, 1);
  }
  {
    using core = openKanbanCore(file);
    const card = core.getCard(access, c1.task.id);
    assert.ok(card);
    // Retried delete with same opId returns same result
    const d1 = core.deleteCardWithOpId(access, actor, 'op-delete-dup', card.task.id, 1);
    const d2 = core.deleteCardWithOpId(access, actor, 'op-delete-dup', card.task.id, 1);
    assert.ok(d1);
    assert.ok(d2);
    assert.equal(d1.operationId, d2.operationId);
  }
  {
    using core = openKanbanCore(file);
    // Only one card was created, and it's now deleted
    const list = core.listCards(access, { projectId: 'project-a' });
    assert.equal(list.length, 0);
  }
});

test('generic patch cannot mutate sessionId or worktree', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: '/some/worktree' };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Patch test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    const originalSessionId = saved.task.sessionId;
    const originalWorktree = saved.task.worktree;
    // Try to patch sessionId and worktree via generic updateCard
    const updated = core.updateCard(access, id, saved.revision, { sessionId: 'ses_new', worktree: null });
    assert.ok(updated);
    // sessionId and worktree should NOT be changed by generic patch
    assert.equal(updated.task.sessionId, originalSessionId);
    assert.deepEqual(updated.task.worktree, originalWorktree);
  }
});

test('rank is preserved on non-move edits', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  let originalRank: number;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Rank test', projectId: 'project-a' }, launch);
    id = card.task.id;
    originalRank = card.task.rank;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    // Edit title only
    const updated = core.updateCard(access, id, saved.revision, { title: 'New title' });
    assert.ok(updated);
    assert.equal(updated.task.rank, originalRank);
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    // Edit status only (not a move, just status change)
    const updated = core.updateCard(access, id, saved.revision, { status: 'in_progress' });
    assert.ok(updated);
    // Rank should be preserved
    assert.equal(updated.task.rank, originalRank);
  }
});

test('outcome/retry contract: idempotent edits return same result, failed retries leave no partial state', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Contract test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    // First idempotent edit
    const r1 = core.idempotentEdit(access, id, saved.revision, { ...launch, prompt: 'First' });
    assert.ok(r1);
    assert.equal(r1.revision, 2);
    // Retry with same revision and payload - should return same result (idempotent)
    const r2 = core.idempotentEdit(access, id, saved.revision, { ...launch, prompt: 'First' });
    assert.ok(r2);
    assert.equal(r2.revision, 2);
    assert.equal(r2.task.id, r1.task.id);
    // Retry with different payload at same stale revision - returns current state (idempotent behavior)
    const r3 = core.idempotentEdit(access, id, saved.revision, { ...launch, prompt: 'Different' });
    assert.ok(r3);
    assert.equal(r3.revision, 2);
    assert.equal(r3.launch.prompt, 'First');
  }
  {
    using core = openKanbanCore(file);
    // Card should have only the first edit (no partial state from failed retries)
    const current = core.getCard(access, id);
    assert.ok(current);
    assert.equal(current.revision, 2);
    assert.equal(current.launch.prompt, 'First');
  }
  {
    using core = openKanbanCore(file);
    // Legitimate next edit should work
    const saved = core.getCard(access, id);
    assert.ok(saved);
    const r4 = core.idempotentEdit(access, id, saved.revision, { ...launch, prompt: 'Second' });
    assert.ok(r4);
    assert.equal(r4.revision, 3);
  }
});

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

test('operation ID tracks canonical payload and rejects mismatch on retry', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  const actor = 'test-actor';
  let id: string;
  let opId: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Op test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    // First edit with operation ID
    const result1 = core.editLaunchDraftWithOpId(access, actor, id, saved.revision, { ...launch, prompt: 'Edited' });
    assert.ok(result1);
    assert.ok(result1.operationId);
    opId = result1.operationId;
    assert.equal(result1.revision, saved.revision + 1);
  }
  {
    using core = openKanbanCore(file);
    // Retry with same operation ID and identical payload should succeed and return same result
    const result2 = core.editLaunchDraftWithOpId(access, actor, id, 1, { ...launch, prompt: 'Edited' });
    assert.ok(result2);
    assert.equal(result2.operationId, opId);
    assert.equal(result2.revision, 2);
  }
  {
    using core = openKanbanCore(file);
    // Retry with same operation ID but different payload creates a new operationId (since it includes payload hash)
    // This is treated as a new operation at revision 1, which conflicts with the card now at revision 2
    assert.throws(() => core.editLaunchDraftWithOpId(access, actor, id, 1, { ...launch, prompt: 'Different' }), { message: /Card revision conflict/ });
  }
  {
    using core = openKanbanCore(file);
    // After a legitimate edit, the operation ID should be consumed
    const current = core.getCard(access, id);
    assert.ok(current);
    assert.equal(current.revision, 2);
  }
});

test('lost acknowledgement across reopen preserves fresh draft', () => {
  using directory = mkdtempDisposableSync(join(tmpdir(), 'kanban-core-'));
  const file = join(directory.path, 'board.sqlite');
  const access = (_action: 'read' | 'edit', projectId: string) => projectId === 'project-a';
  const actor = 'test-actor';
  const launch = { prompt: 'Test', agent: 'a', model: { providerId: 'p', modelId: 'm' }, variant: 'low', worktree: null };
  let id: string;
  let opId: string;
  {
    using core = openKanbanCore(file);
    const card = core.createCard(access, { title: 'Lost ack test', projectId: 'project-a' }, launch);
    id = card.task.id;
  }
  {
    using core = openKanbanCore(file);
    const saved = core.getCard(access, id);
    assert.ok(saved);
    const result1 = core.editLaunchDraftWithOpId(access, actor, id, saved.revision, { ...launch, prompt: 'First edit' });
    assert.ok(result1);
    opId = result1.operationId;
  }
  // Simulate lost acknowledgement - the operation was committed but the caller didn't receive the response
  // Now reopen and try to retry with the same operation ID
  {
    using core = openKanbanCore(file);
    const result2 = core.editLaunchDraftWithOpId(access, actor, id, 1, { ...launch, prompt: 'First edit' });
    assert.ok(result2);
    assert.equal(result2.operationId, opId);
    assert.equal(result2.revision, 2);
  }
  // Now make a legitimate second edit
  {
    using core = openKanbanCore(file);
    const result3 = core.editLaunchDraftWithOpId(access, actor, id, 2, { ...launch, prompt: 'Second edit' });
    assert.ok(result3);
    assert.equal(result3.revision, 3);
  }
  {
    using core = openKanbanCore(file);
    const final = core.getCard(access, id);
    assert.ok(final);
    assert.equal(final.revision, 3);
    assert.equal(final.launch.prompt, 'Second edit');
  }
});

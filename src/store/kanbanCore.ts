import { DatabaseSync } from 'node:sqlite';
import { rankAtEnd } from '../domain/board.ts';
import { applyPatch, createTask, DESCRIPTION_MAX, parseTask, type TaskDraft, type TaskStatus } from '../domain/task.ts';
import { createHash } from 'node:crypto';

type ProjectAccess = (action: 'read' | 'edit' | 'delete', projectId: string) => boolean;
type LaunchDraft = {
  prompt: string;
  agent: string;
  model: { providerId: string; modelId: string };
  variant: string | null;
  worktree: string | null;
};

const parseLaunchDraft = (value: unknown): LaunchDraft => {
  if (!value || typeof value !== 'object' || !('prompt' in value) || !('agent' in value) ||
      !('model' in value) || !('variant' in value) || !('worktree' in value)) throw new Error('Invalid launch draft');
  const { prompt, agent, model, variant, worktree } = value;
  if (typeof prompt !== 'string' || prompt.length > DESCRIPTION_MAX || typeof agent !== 'string' ||
      !model || typeof model !== 'object' || !('providerId' in model) || !('modelId' in model) ||
      typeof model.providerId !== 'string' || typeof model.modelId !== 'string' ||
      (variant !== null && typeof variant !== 'string') || (worktree !== null && typeof worktree !== 'string')) {
    throw new Error('Invalid launch draft');
  }
  return { prompt, agent, model: { providerId: model.providerId, modelId: model.modelId }, variant, worktree };
};

/** The trusted caller supplies the database path and project policy. */
export const openKanbanCore = (file: string) => {
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      task TEXT NOT NULL,
      launch TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0)
    ) STRICT`);
    db.exec(`CREATE TABLE IF NOT EXISTS operations (
      operation_id TEXT PRIMARY KEY,
      actor TEXT NOT NULL,
      card_id TEXT NOT NULL,
      expected_revision INTEGER NOT NULL,
      payload TEXT NOT NULL,
      result_revision INTEGER,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
    ) STRICT`);
    const find = db.prepare('SELECT project_id, task, launch, revision FROM cards WHERE id = ?');
    const insert = db.prepare('INSERT INTO cards (id, project_id, task, launch, revision) VALUES (?, ?, ?, ?, 1)');
    const update = db.prepare('UPDATE cards SET task = ?, launch = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
    const column = db.prepare("SELECT task FROM cards WHERE json_extract(task, '$.status') = 'backlog'");
    const listAll = db.prepare("SELECT id, project_id, task, launch, revision FROM cards");
    const insertOp = db.prepare('INSERT INTO operations (operation_id, actor, card_id, expected_revision, payload) VALUES (?, ?, ?, ?, ?)');
    const getOp = db.prepare('SELECT * FROM operations WHERE operation_id = ?');
    const updateOp = db.prepare('UPDATE operations SET result_revision = ? WHERE operation_id = ?');

    const getCard = (access: ProjectAccess, id: string) => {
      const row = find.get(id);
      if (typeof row?.project_id !== 'string' || !access('read', row.project_id)) return null;
      if (typeof row.task !== 'string' || typeof row.launch !== 'string' || typeof row.revision !== 'number') {
        throw new Error('Invalid stored card');
      }
      const task = parseTask(JSON.parse(row.task));
      if (task.id !== id || task.projectId !== row.project_id) throw new Error('Invalid stored card');
      return { task, launch: parseLaunchDraft(JSON.parse(row.launch)), revision: row.revision };
    };

    const listCards = (access: ProjectAccess, filters: { projectId?: string; status?: TaskStatus; query?: string } = {}) => {
      const rows = listAll.all() as Array<{ id: string; project_id: string; task: string; launch: string; revision: number }>;
      return rows
        .filter(row => {
          if (typeof row.project_id !== 'string' || !access('read', row.project_id)) return false;
          if (filters.projectId && row.project_id !== filters.projectId) return false;
          if (filters.status) {
            try {
              const task = parseTask(JSON.parse(row.task));
              if (task.status !== filters.status) return false;
            } catch {
              return false;
            }
          }
          if (filters.query) {
            try {
              const task = parseTask(JSON.parse(row.task));
              const haystack = `${task.title} ${task.description}`.toLowerCase();
              if (!haystack.includes(filters.query.toLowerCase())) return false;
            } catch {
              return false;
            }
          }
          return true;
        })
        .map(row => {
          const task = parseTask(JSON.parse(row.task));
          return { task, launch: parseLaunchDraft(JSON.parse(row.launch)), revision: row.revision };
        });
    };

    const createCard = (access: ProjectAccess, draft: Pick<TaskDraft, 'title' | 'description' | 'projectId'>, settings: LaunchDraft) => {
      const card = createTask({ title: draft.title, description: draft.description, projectId: draft.projectId }, 0);
      if (card.projectId === null || !access('edit', card.projectId) || !access('read', card.projectId)) {
        throw new Error('Project unavailable');
      }
      const launch = parseLaunchDraft(settings);
      db.exec('BEGIN IMMEDIATE');
      try {
        const tasks = column.all().map(({ task }) => {
          if (typeof task !== 'string') throw new Error('Invalid stored card');
          return parseTask(JSON.parse(task));
        });
        const task = { ...card, rank: rankAtEnd(tasks, card.status) };
        insert.run(task.id, card.projectId, JSON.stringify(task), JSON.stringify(launch));
        db.exec('COMMIT');
        return { task, launch, revision: 1 };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    };

    const editLaunchDraft = (access: ProjectAccess, id: string, expectedRevision: number, settings: LaunchDraft) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      const launch = parseLaunchDraft(settings);
      const task = applyPatch(card.task, {});
      const result = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
      if (result.changes === 0) throw new Error('Card revision conflict');
      return { task, launch, revision: expectedRevision + 1 };
    };

    const editLaunchDraftWithOpId = (access: ProjectAccess, actor: string, id: string, expectedRevision: number, settings: LaunchDraft) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      const launch = parseLaunchDraft(settings);
      const task = applyPatch(card.task, {});
      // Canonical payload for operation tracking: task WITHOUT timestamps (stable for retries)
      const { updatedAt, createdAt, ...taskWithoutTimestamps } = task;
      const canonicalPayload = JSON.stringify({ task: taskWithoutTimestamps, launch });
      const payloadHash = createHash('sha256').update(canonicalPayload).digest('hex').slice(0, 16);
      const operationId = `${actor}:${id}:${expectedRevision}:${payloadHash}`;
      // Check if operation already exists
      const existingOp = getOp.get(operationId) as { operation_id: string; actor: string; card_id: string; expected_revision: number; payload: string; result_revision: number | null } | undefined;
      if (existingOp) {
        if (existingOp.payload !== canonicalPayload) throw new Error('Payload mismatch');
        if (existingOp.result_revision !== null) {
          // Return the already committed result regardless of expectedRevision
          const current = getCard(access, id);
          if (!current) throw new Error('Card not found');
          return { task: current.task, launch: current.launch, revision: existingOp.result_revision, operationId };
        }
        // Operation was in-flight but not yet recorded as complete - try to complete it
        // Use the current card revision for the update to handle lost acknowledgements
        const currentCard = getCard(access, id);
        if (!currentCard) throw new Error('Card not found');
        const result = update.run(JSON.stringify(task), JSON.stringify(launch), id, currentCard.revision);
        if (result.changes === 0) throw new Error('Card revision conflict');
        updateOp.run(currentCard.revision, operationId);
        return { task, launch, revision: currentCard.revision, operationId };
      }
      // New operation
      insertOp.run(operationId, actor, id, expectedRevision, canonicalPayload);
      const result = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
      if (result.changes === 0) {
        // Rollback operation record on conflict
        db.prepare('DELETE FROM operations WHERE operation_id = ?').run(operationId);
        throw new Error('Card revision conflict');
      }
      updateOp.run(expectedRevision + 1, operationId);
      return { task, launch, revision: expectedRevision + 1, operationId };
    };

    const updateCard = (access: ProjectAccess, id: string, expectedRevision: number, patch: TaskPatch) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      // Project change requires edit grant on both source and destination
      const changingProject = 'projectId' in patch && patch.projectId !== card.task.projectId;
      if (changingProject) {
        const newProjectId = patch.projectId;
        if (newProjectId === null || !access('edit', newProjectId)) throw new Error('Project unavailable');
      }
      // Prevent mutation of trusted session linkage via generic patch
      const { sessionId, worktree, ...safePatch } = patch;
      const task = applyPatch(card.task, safePatch);
      // Preserve rank on non-move edits (unless explicitly changing rank)
      if (!('rank' in patch)) {
        task.rank = card.task.rank;
      }
      const launch = card.launch;
      if (changingProject) {
        const updateWithProject = db.prepare('UPDATE cards SET task = ?, launch = ?, project_id = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
        const result = updateWithProject.run(JSON.stringify(task), JSON.stringify(launch), task.projectId, id, expectedRevision);
        if (result.changes === 0) throw new Error('Card revision conflict');
      } else {
        const result = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
        if (result.changes === 0) throw new Error('Card revision conflict');
      }
      return { task, launch, revision: expectedRevision + 1 };
    };

    const deleteCard = (access: ProjectAccess, id: string, expectedRevision: number) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('delete', card.task.projectId)) throw new Error('Project unavailable');
      const del = db.prepare('DELETE FROM cards WHERE id = ? AND revision = ?');
      const result = del.run(id, expectedRevision);
      if (result.changes === 0) throw new Error('Card revision conflict');
      return true;
    };

    const idempotentEdit = (access: ProjectAccess, id: string, expectedRevision: number, settings: LaunchDraft) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      const launch = parseLaunchDraft(settings);
      const task = applyPatch(card.task, {});
      const result = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
      if (result.changes === 0) {
        const current = getCard(access, id);
        if (current) return { task: current.task, launch: current.launch, revision: current.revision };
        throw new Error('Card revision conflict');
      }
      return { task, launch, revision: expectedRevision + 1 };
    };

    return { getCard, listCards, createCard, editLaunchDraft, editLaunchDraftWithOpId, updateCard, deleteCard, idempotentEdit, [Symbol.dispose]: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
};

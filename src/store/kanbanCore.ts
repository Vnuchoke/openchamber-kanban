import { DatabaseSync } from 'node:sqlite';
import { rankAtEnd } from '../domain/board.ts';
import { applyPatch, createTask, DESCRIPTION_MAX, parseTask, type TaskDraft, type TaskPatch, type TaskStatus } from '../domain/task.ts';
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
    db.exec(`CREATE TABLE IF NOT EXISTS orphan_dismissals (
      card_id TEXT PRIMARY KEY,
      operation_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      dismissed_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now') * 1000)
    ) STRICT`);

    const find = db.prepare('SELECT project_id, task, launch, revision FROM cards WHERE id = ?');
    const listAll = db.prepare("SELECT id, project_id, task, launch, revision FROM cards");
    const insert = db.prepare('INSERT INTO cards (id, project_id, task, launch, revision) VALUES (?, ?, ?, ?, 1)');
    const update = db.prepare('UPDATE cards SET task = ?, launch = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
    const updateWithProject = db.prepare('UPDATE cards SET task = ?, launch = ?, project_id = ?, revision = revision + 1 WHERE id = ? AND revision = ?');
    const column = db.prepare("SELECT task FROM cards WHERE json_extract(task, '$.status') = 'backlog'");
    const del = db.prepare('DELETE FROM cards WHERE id = ? AND revision = ?');
    const insertOp = db.prepare('INSERT INTO operations (operation_id, actor, card_id, expected_revision, payload) VALUES (?, ?, ?, ?, ?)');
    const getOp = db.prepare('SELECT * FROM operations WHERE operation_id = ?');
    const updateOp = db.prepare('UPDATE operations SET result_revision = ? WHERE operation_id = ?');
    const insertDismissal = db.prepare('INSERT INTO orphan_dismissals (card_id, operation_id, actor) VALUES (?, ?, ?)');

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

    // ---- Core mutation with client-supplied operationId ----
    // All mutations are atomic: the operation record is inserted and the mutation applied in a single transaction.
    // Replay with same operationId returns the committed result.
    // Payload mismatch throws. Actor mismatch throws.
    // No in-flight auto-complete branch.

    const executeMutation = <T extends { task: any; launch: any; revision: number },>(
      operationId: string,
      actor: string,
      expectedRevision: number,
      payload: object,
      mutationFn: () => T,
      access: ProjectAccess,
      getCardFn: (access: ProjectAccess, id: string) => { task: any; launch: any; revision: number } | null,
      cardId: string
    ): T & { operationId: string; revision: number } => {
      const canonicalPayload = JSON.stringify(payload);
      const existingOp = getOp.get(operationId) as
        | { operation_id: string; actor: string; card_id: string; expected_revision: number; payload: string; result_revision: number | null }
        | undefined;

      if (existingOp) {
        if (existingOp.actor !== actor) throw new Error('Actor mismatch');
        if (existingOp.payload !== canonicalPayload) throw new Error('Payload mismatch');
        if (existingOp.result_revision !== null) {
          // Return committed result with full card state - use card_id from operation record
          const replayCardId = existingOp.card_id || cardId;
          const current = getCardFn(access, replayCardId);
          if (!current) throw new Error('Card not found');
          return { ...current, operationId, revision: existingOp.result_revision } as T & { operationId: string; revision: number };
        }
        // Operation exists but not yet recorded as complete - this should not happen with atomic design
        throw new Error('Operation in inconsistent state');
      }

      // New operation - atomic transaction using BEGIN/COMMIT/ROLLBACK
      const canonicalPayloadStr = JSON.stringify(payload);
      db.exec('BEGIN IMMEDIATE');
      try {
        insertOp.run(operationId, actor, '', expectedRevision, JSON.stringify(payload));
        const result = mutationFn();
        // For create (expectedRevision=0), update the operation with the generated card ID
        if (expectedRevision === 0 && result.task?.id) {
          db.prepare('UPDATE operations SET card_id = ? WHERE operation_id = ?').run(result.task.id, operationId);
        }
        updateOp.run(result.revision, operationId);
        db.exec('COMMIT');
        return { ...result, operationId, revision: result.revision } as T & { operationId: string; revision: number };
      } catch (error) {
        db.exec('ROLLBACK');
        // Rollback operation record on conflict
        db.prepare('DELETE FROM operations WHERE operation_id = ?').run(operationId);
        throw error;
      }
    };

    // ---- Create with client-supplied opId ----
    const createCardWithOpId = (
      access: ProjectAccess,
      actor: string,
      operationId: string,
      draft: Pick<TaskDraft, 'title' | 'description' | 'projectId'>,
      settings: LaunchDraft
    ) => {
      const card = createTask({ title: draft.title, description: draft.description, projectId: draft.projectId }, 0);
      if (card.projectId === null || !access('edit', card.projectId) || !access('read', card.projectId)) {
        throw new Error('Project unavailable');
      }
      const launch = parseLaunchDraft(settings);
      const tasks = column.all().map(({ task }) => {
        if (typeof task !== 'string') throw new Error('Invalid stored card');
        return parseTask(JSON.parse(task));
      });
      const task = { ...card, rank: rankAtEnd(tasks, card.status) };

      // Canonical payload for create: only draft + launch, NOT computed rank or generated ID
      const canonicalPayload = { draft: { title: draft.title, description: draft.description, projectId: draft.projectId }, launch };

      const result = executeMutation(
        operationId,
        actor,
        0,
        canonicalPayload,
        () => {
          insert.run(task.id, task.projectId, JSON.stringify(task), JSON.stringify(launch));
          return { task, launch, revision: 1 };
        },
        access,
        getCard,
        task.id
      );

      return { task: result.task, launch: result.launch, revision: result.revision, operationId: result.operationId };
    };

    // ---- Edit launch draft with client-supplied opId ----
    const editLaunchDraftWithOpId = (
      access: ProjectAccess,
      actor: string,
      operationId: string,
      id: string,
      expectedRevision: number,
      settings: LaunchDraft
    ) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      const launch = parseLaunchDraft(settings);
      // Canonical payload for edit: only the launch draft being set
      const canonicalPayload = { launch };

      const result = executeMutation(
        operationId,
        actor,
        expectedRevision,
        canonicalPayload,
        () => {
          const task = applyPatch(card.task, {});
          const updateResult = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
          if (updateResult.changes === 0) throw new Error('Card revision conflict');
          return { task, launch, revision: expectedRevision + 1 };
        },
        access,
        getCard,
        id
      );

      return { task: result.task, launch: result.launch, revision: result.revision, operationId: result.operationId };
    };

    // ---- Update card (move, status, rank, etc.) with client-supplied opId ----
    const updateCardWithOpId = (
      access: ProjectAccess,
      actor: string,
      operationId: string,
      id: string,
      expectedRevision: number,
      patch: TaskPatch
    ) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      // Project change intent is determined solely from the patch (stable across replays)
      const projectChange = 'projectId' in patch && patch.projectId !== null ? patch.projectId : null;
      if (projectChange !== null && !access('edit', projectChange)) throw new Error('Project unavailable');
      const { sessionId, worktree, ...safePatch } = patch;
      const task = applyPatch(card.task, safePatch);
      if (!('rank' in patch)) {
        task.rank = card.task.rank;
      }
      const launch = card.launch;
      const { updatedAt, createdAt, ...taskWithoutTimestamps } = task;
      // Canonical payload based on stable inputs: patch intent, not current card state
      const canonicalPayload = { task: taskWithoutTimestamps, launch, projectChange };

      const result = executeMutation(
        operationId,
        actor,
        expectedRevision,
        canonicalPayload,
        () => {
          const isProjectChange = projectChange !== null;
          if (isProjectChange) {
            const updateResult = updateWithProject.run(JSON.stringify(task), JSON.stringify(launch), task.projectId, id, expectedRevision);
            if (updateResult.changes === 0) throw new Error('Card revision conflict');
          } else {
            const updateResult = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
            if (updateResult.changes === 0) throw new Error('Card revision conflict');
          }
          return { task, launch, revision: expectedRevision + 1 };
        },
        access,
        getCard,
        id
      );

      return { task: result.task, launch: result.launch, revision: result.revision, operationId: result.operationId };
    };

    // ---- Delete with client-supplied opId ----
    const deleteCardWithOpId = (
      access: ProjectAccess,
      actor: string,
      operationId: string,
      id: string,
      expectedRevision: number
    ) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('delete', card.task.projectId)) throw new Error('Project unavailable');

      const payload = { cardId: id, hadSession: !!card.task.sessionId, hadWorktree: !!card.task.worktree };

      const result = executeMutation(
        operationId,
        actor,
        expectedRevision,
        payload,
        () => {
          const deleteResult = del.run(id, expectedRevision);
          if (deleteResult.changes === 0) throw new Error('Card revision conflict');
          // Record orphan dismissal
          insertDismissal.run(id, operationId, actor);
          // Return the card state before deletion for replay
          return { task: card.task, launch: card.launch, revision: expectedRevision };
        },
        access,
        getCard,
        id
      );

      return { operationId: result.operationId, revision: result.revision };
    };

    // ---- Legacy simple create (for backward compatibility with existing tests) ----
    const createCard = (access: ProjectAccess, draft: Pick<TaskDraft, 'title' | 'description' | 'projectId'>, settings: LaunchDraft) => {
      return createCardWithOpId(access, 'legacy', `legacy-create-${Date.now()}-${Math.random().toString(36).slice(2)}`, draft, settings);
    };

    // ---- Legacy simple edit (for backward compatibility) ----
    const editLaunchDraft = (access: ProjectAccess, id: string, expectedRevision: number, settings: LaunchDraft) => {
      return editLaunchDraftWithOpId(access, 'legacy', `legacy-edit-${Date.now()}-${Math.random().toString(36).slice(2)}`, id, expectedRevision, settings);
    };

    // ---- Legacy simple update (for backward compatibility) ----
    const updateCard = (access: ProjectAccess, id: string, expectedRevision: number, patch: TaskPatch) => {
      return updateCardWithOpId(access, 'legacy', `legacy-update-${Date.now()}-${Math.random().toString(36).slice(2)}`, id, expectedRevision, patch);
    };

    // ---- Legacy simple delete (for backward compatibility) ----
    const deleteCard = (access: ProjectAccess, id: string, expectedRevision: number) => {
      return deleteCardWithOpId(access, 'legacy', `legacy-delete-${Date.now()}-${Math.random().toString(36).slice(2)}`, id, expectedRevision);
    };

    // ---- Legacy idempotentEdit (for backward compatibility) ----
    const idempotentEdit = (access: ProjectAccess, id: string, expectedRevision: number, settings: LaunchDraft) => {
      const card = getCard(access, id);
      if (!card || card.task.projectId === null || !access('edit', card.task.projectId)) throw new Error('Project unavailable');
      const launch = parseLaunchDraft(settings);
      const task = applyPatch(card.task, {});
      const { updatedAt, createdAt, ...taskWithoutTimestamps } = task;
      const canonicalPayload = { task: taskWithoutTimestamps, launch };
      const canonicalPayloadStr = JSON.stringify(canonicalPayload);
      const payloadHash = createHash('sha256').update(canonicalPayloadStr).digest('hex').slice(0, 16);
      const operationId = `legacy-idempotent-${expectedRevision}-${payloadHash}`;

      return executeMutation(
        `idempotent-${operationId}`,
        'legacy',
        expectedRevision,
        { task: { ...canonicalPayload.task }, launch: canonicalPayload.launch },
        () => {
          const launch = parseLaunchDraft(settings);
          const task = applyPatch(card.task, {});
          const updateResult = update.run(JSON.stringify(task), JSON.stringify(launch), id, expectedRevision);
          if (updateResult.changes === 0) {
            // Stale retry - return current state (idempotent)
            const current = getCard(access, id);
            if (current) return { task: current.task, launch: current.launch, revision: current.revision };
            throw new Error('Card not found');
          }
          return { task, launch, revision: expectedRevision + 1 };
        },
        access,
        getCard,
        id
      );
    };

    return {
      getCard,
      listCards,
      createCard,
      createCardWithOpId,
      editLaunchDraft,
      editLaunchDraftWithOpId,
      updateCard,
      updateCardWithOpId,
      deleteCard,
      deleteCardWithOpId,
      idempotentEdit,
      [Symbol.dispose]: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
};
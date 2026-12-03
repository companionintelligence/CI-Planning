import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sqlite } from '../src/db/index.js';
import { SYSTEM_OWNER } from '../src/lib/context.js';
import { api, resetDb, startTestServer, type TestServer } from './helpers.js';

const model = vi.hoisted(() => vi.fn());
vi.mock('../src/mcp/ollama.js', async (original) => ({
  ...(await original<typeof import('../src/mcp/ollama.js')>()),
  generateJson: model,
  status: vi.fn(async () => ({ provider: 'ollama', modelSources: { quality: 'default' }, models: ['gemma3:12b'] })),
}));

let server: TestServer;
beforeAll(async () => { server = await startTestServer(); });
afterAll(async () => { await server.close(); });
beforeEach(() => { resetDb(); model.mockReset(); });

const plan = (text: string, screen?: unknown) => api<{ reply: string; actions: unknown[] }>(server.url, '/api/task-agent/plan', { method: 'POST', json: { text, screen } });

describe('task agent proposals', () => {
  it('proposes an owned task update without writing it', async () => {
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES ('agent-task', 'Call Sam', ?, 'open')").run(SYSTEM_OWNER);
    model.mockResolvedValue({ reply: 'I can move Call Sam to Friday.', actions: [{ kind: 'update_task', task_id: 'agent-task', scheduled_for: '2026-11-27' }] });
    const response = await plan('Move Call Sam to Friday');
    expect(response.status).toBe(200);
    expect(response.body.actions).toEqual([{ kind: 'update_task', task_id: 'agent-task', scheduled_for: '2026-11-27' }]);
    expect(sqlite.prepare("SELECT scheduled_for FROM tasks WHERE id = 'agent-task'").get()).toMatchObject({ scheduled_for: null });
  });

  it('rejects invented task IDs and invalid dates', async () => {
    model.mockResolvedValue({ reply: 'Done.', actions: [{ kind: 'update_task', task_id: 'other-owner-task', scheduled_for: '2026-02-31' }] });
    const response = await plan('Move a task');
    expect(response.status).toBe(200);
    expect(response.body.actions).toEqual([]);
    expect(response.body.reply).toMatch(/could not match/i);
  });

  it('does not turn a move into an extra objective link when the source is missing', async () => {
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES ('agent-task', 'Call Sam', ?, 'open')").run(SYSTEM_OWNER);
    sqlite.prepare("INSERT INTO objectives (id, owner_id, title, created_at, updated_at) VALUES ('from-objective', ?, 'Current', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP), ('to-objective', ?, 'Next', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").run(SYSTEM_OWNER, SYSTEM_OWNER);
    sqlite.prepare("INSERT INTO objective_tasks (objective_id, task_id) VALUES ('from-objective', 'agent-task')").run();
    model.mockResolvedValue({ reply: 'I can move it.', actions: [{ kind: 'move_task', task_id: 'agent-task', target_objective_id: 'to-objective' }] });
    const response = await plan('Move Call Sam to Next');
    expect(response.body.actions).toEqual([]);
  });

  it('proposes a note and draft fields without writing either', async () => {
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES ('agent-task', 'Call Sam', ?, 'open')").run(SYSTEM_OWNER);
    model.mockResolvedValue({ reply: 'I can add that note.', actions: [{ kind: 'add_note', task_id: 'agent-task', body: 'Discuss Friday' }, { kind: 'draft_task', task_id: 'agent-task', priority: 1 }] });
    const response = await plan('Add a note to Call Sam and suggest high priority');
    expect(response.body.actions).toEqual([{ kind: 'add_note', task_id: 'agent-task', body: 'Discuss Friday' }, { kind: 'draft_task', task_id: 'agent-task', priority: 1 }]);
    expect(sqlite.prepare("SELECT count(*) AS count FROM task_notes WHERE task_id = 'agent-task'").get()).toMatchObject({ count: 0 });
  });

  it('appends multiple timestamped notes and keeps them owner scoped', async () => {
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES ('agent-task', 'Call Sam', ?, 'open')").run(SYSTEM_OWNER);
    for (const body of ['First', 'Second']) {
      const response = await api(server.url, '/api/task-agent/tasks/agent-task/notes', { method: 'POST', json: { body } });
      expect(response.status).toBe(201);
    }
    const response = await api<{ notes: Array<{ body: string; created_at: string }> }>(server.url, '/api/task-agent/tasks/agent-task/notes');
    expect(response.body.notes).toHaveLength(2);
    expect(response.body.notes.map((note) => note.body)).toEqual(expect.arrayContaining(['First', 'Second']));
    expect(response.body.notes.every((note) => !Number.isNaN(Date.parse(note.created_at)))).toBe(true);
    expect((await api(server.url, '/api/task-agent/tasks/no-such-task/notes')).status).toBe(404);
  });

  it('plans multiple new task drafts for an existing time block without writing', async () => {
    sqlite.prepare("INSERT INTO time_blocks (id, owner_id, title, block_kind, start_at, end_at) VALUES ('morning-block', ?, 'Morning', 'timeblock', ?, ?)").run(SYSTEM_OWNER, new Date(Date.now() + 86400000).toISOString(), new Date(Date.now() + 90000000).toISOString());
    model.mockResolvedValue({ reply: 'I can draft those tasks for Morning.', actions: [{ kind: 'create_tasks', tasks: [{ title: 'Breakfast', estimated_minutes: 15 }, { title: 'Feed the cats', estimated_minutes: 15 }], target_block_id: 'morning-block' }] });
    const response = await plan('Add breakfast and feed the cats to the Morning time block', { path: '/calendar', tab: 'schedule', selectedBlockId: 'morning-block' });
    expect(model.mock.calls.at(-1)?.[1]).toMatchObject({ model: 'gemma3:12b' });
    expect(response.body.actions).toEqual([{ kind: 'create_tasks', tasks: [{ title: 'Breakfast', estimated_minutes: 15 }, { title: 'Feed the cats', estimated_minutes: 15 }], target_block_id: 'morning-block' }]);
    expect(sqlite.prepare("SELECT count(*) AS count FROM tasks WHERE title IN ('Breakfast', 'Feed the cats')").get()).toMatchObject({ count: 0 });
  });

  it('rejects a plan that targets an invented time block', async () => {
    model.mockResolvedValue({ reply: 'Ready.', actions: [{ kind: 'create_tasks', tasks: [{ title: 'Breakfast' }], target_block_id: 'other-owner-block' }] });
    const response = await plan('Add breakfast to my Morning block');
    expect(response.body.actions).toEqual([]);
  });

  it('rejects an empty request before invoking the model', async () => {
    const response = await plan('  ');
    expect(response.status).toBe(422);
    expect(model).not.toHaveBeenCalled();
  });

  it('reports an archived task state outside the recent task window', async () => {
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status, priority, created_at) VALUES ('old-task', 'File tax return', ?, 'done', 1, '2020-01-01')").run(SYSTEM_OWNER);
    const insert = sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES (?, 'Filler', ?, 'open')");
    for (let i = 0; i < 210; i++) insert.run(`filler-${i}`, SYSTEM_OWNER);
    const response = await plan('What is the status of File tax return?');
    expect(response.body.reply).toContain('“File tax return” is done');
    expect(response.body.actions).toEqual([]);
    expect(model).not.toHaveBeenCalled();
  });

  it('recaps owner metrics from data without asking the model', async () => {
    const response = await plan('Recap my metrics this week');
    expect(response.status).toBe(200);
    expect(response.body.reply).toContain('Over the last 7 days:');
    expect(response.body.reply).toContain('currently open');
    expect(model).not.toHaveBeenCalled();
  });

  it('reports the current screen and selected task from semantic context', async () => {
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES ('agent-task', 'Call Sam', ?, 'scheduled')").run(SYSTEM_OWNER);
    const response = await plan('What is on this screen?', { path: '/balance', tab: 'metrics', selectedTaskId: 'agent-task', headings: ['Life Balance', 'Metrics'] });
    expect(response.body.reply).toContain('/balance, metrics tab');
    expect(response.body.reply).toContain('Selected task: “Call Sam” is scheduled');
    expect(model).not.toHaveBeenCalled();
  });
});

describe('task agent inbox', () => {
  const seedSuggestion = (id: string, title: string, sourceKind: string) =>
    sqlite
      .prepare(`INSERT INTO possible_tasks (id, raw_title, source_kind, source_ref, confidence, status, proposed_owner_id) VALUES (?, ?, ?, ?, 0.9, 'pending', ?)`)
      .run(id, title, sourceKind, id, SYSTEM_OWNER);
  const ask = (text: string) =>
    api<{ reply: string; actions: unknown[]; suggestions?: Array<{ id: string; waiting: boolean }> }>(server.url, '/api/task-agent/plan', { method: 'POST', json: { text } });

  it('reads the waiting inbox suggestions from the data, without asking the model', async () => {
    seedSuggestion('sug-mail', 'Reply to the vendor', 'gmail');
    seedSuggestion('sug-memory', 'Attend the planning review', 'memory');
    const response = await ask("What's in my inbox?");
    expect(model).not.toHaveBeenCalled();
    expect(response.body.reply).toMatch(/2 suggestions are waiting/);
    expect(response.body.reply).toMatch(/Reply to the vendor/);
    expect(response.body.suggestions?.map((row) => row.id).sort()).toEqual(['sug-mail', 'sug-memory']);
  });

  it('proposes promoting a named suggestion, and never promotes it itself', async () => {
    seedSuggestion('sug-memory', 'Attend the planning review', 'memory');
    model.mockResolvedValue({ reply: 'I can promote it.', actions: [{ kind: 'promote_suggestion', possible_task_id: 'sug-memory', mode: 'schedule', scheduled_for: '2026-12-03', task_time: '09:30' }] });
    const response = await ask('Promote the planning review for Thursday at 9:30');
    expect(response.body.actions).toEqual([{ kind: 'promote_suggestion', possible_task_id: 'sug-memory', suggestion_title: 'Attend the planning review', mode: 'schedule', scheduled_for: '2026-12-03', task_time: '09:30' }]);
    expect(sqlite.prepare("SELECT status FROM possible_tasks WHERE id = 'sug-memory'").get()).toMatchObject({ status: 'pending' });
  });

  it('rejects a schedule promotion without a valid date, and invented suggestion IDs', async () => {
    seedSuggestion('sug-memory', 'Attend the planning review', 'memory');
    model.mockResolvedValueOnce({ reply: 'ok', actions: [{ kind: 'promote_suggestion', possible_task_id: 'sug-memory', mode: 'schedule' }] });
    expect((await ask('Promote the planning review')).body.actions).toEqual([]);
    model.mockResolvedValueOnce({ reply: 'ok', actions: [{ kind: 'dismiss_suggestion', possible_task_id: 'invented' }] });
    expect((await ask('Dismiss the vendor one')).body.actions).toEqual([]);
  });

  it('proposes a merge and a dismissal, and changes neither', async () => {
    seedSuggestion('sug-mail', 'Reply to the vendor', 'gmail');
    sqlite.prepare("INSERT INTO tasks (id, title, owner_id, status) VALUES ('agent-task', 'Vendor follow-up', ?, 'open')").run(SYSTEM_OWNER);
    model.mockResolvedValue({ reply: 'I can fold it in.', actions: [{ kind: 'merge_suggestion', possible_task_id: 'sug-mail', task_id: 'agent-task' }, { kind: 'dismiss_suggestion', possible_task_id: 'sug-mail' }] });
    const response = await ask('Merge the vendor reply into my vendor follow-up, then dismiss it');
    expect(response.body.actions).toEqual([
      { kind: 'merge_suggestion', possible_task_id: 'sug-mail', suggestion_title: 'Reply to the vendor', task_id: 'agent-task' },
      { kind: 'dismiss_suggestion', possible_task_id: 'sug-mail', suggestion_title: 'Reply to the vendor' },
    ]);
    expect(sqlite.prepare("SELECT status FROM possible_tasks WHERE id = 'sug-mail'").get()).toMatchObject({ status: 'pending' });
  });
});

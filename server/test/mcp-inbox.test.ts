import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildAppMcpServer } from '../src/mcp/app-server.js';

type Call = { method: string; path: string; body?: unknown };

/** Connect an MCP client to the app server, with REST replaced by a recorder. */
async function connect() {
  const calls: Call[] = [];
  const request = async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return { ok: true };
  };
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await buildAppMcpServer(request).connect(serverTransport);
  const client = new Client({ name: 'inbox-test', version: '1.0.0' });
  await client.connect(clientTransport);
  return { client, calls };
}

describe('MCP task inbox tools', () => {
  it('reads the inbox by default, and every pending suggestion on request', async () => {
    const { client, calls } = await connect();
    await client.callTool({ name: 'possible_tasks_list', arguments: {} });
    await client.callTool({ name: 'possible_tasks_list', arguments: { scope: 'all_pending' } });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /api/possible-tasks?review=1',
      'GET /api/possible-tasks',
    ]);
  });

  it('promotes into each mode and passes the mode and scheduling overrides through', async () => {
    const { client, calls } = await connect();
    await client.callTool({ name: 'possible_task_review', arguments: { possible_task_id: 'p1', action: 'promote', mode: 'flight_plan' } });
    await client.callTool({
      name: 'possible_task_review',
      arguments: { possible_task_id: 'p2', action: 'promote', mode: 'schedule', scheduled_for: '2026-12-02', task_time: '09:30', estimated_minutes: 45 },
    });
    await client.callTool({ name: 'possible_task_review', arguments: { possible_task_id: 'p3', action: 'promote', mode: 'someday' } });
    expect(calls).toEqual([
      { method: 'POST', path: '/api/possible-tasks/p1/promote', body: { mode: 'flight_plan' } },
      {
        method: 'POST',
        path: '/api/possible-tasks/p2/promote',
        body: { mode: 'schedule', scheduled_for: '2026-12-02', task_time: '09:30', estimated_minutes: 45 },
      },
      { method: 'POST', path: '/api/possible-tasks/p3/promote', body: { mode: 'someday' } },
    ]);
  });

  it('merges a suggestion into an existing task, and dismisses one', async () => {
    const { client, calls } = await connect();
    await client.callTool({ name: 'possible_task_review', arguments: { possible_task_id: 'p4', action: 'merge', task_id: 't9' } });
    await client.callTool({ name: 'possible_task_review', arguments: { possible_task_id: 'p4', action: 'dismiss' } });
    expect(calls).toEqual([
      { method: 'POST', path: '/api/possible-tasks/p4/merge', body: { task_id: 't9' } },
      { method: 'POST', path: '/api/possible-tasks/p4/dismiss', body: {} },
    ]);
  });

  it('refuses a merge without a task id, and makes no REST call', async () => {
    const { client, calls } = await connect();
    const result = await client.callTool({ name: 'possible_task_review', arguments: { possible_task_id: 'p4', action: 'merge' } });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

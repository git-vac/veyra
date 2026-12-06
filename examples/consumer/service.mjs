import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';

const [file] = process.argv.slice(2);
if (!file) throw new Error('Usage: node service.mjs workspace.sqlite');
const db = new DatabaseSync(file);
const update = db.prepare(`
  UPDATE board_items SET status = ? WHERE item_id = ? AND workspace_id = ?
  AND EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = ? AND bearer_token = ?)
`);

function respond(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

async function route(request, response) {
  const path = /^\/v1\/workspaces\/([a-z0-9-]+)\/items\/([a-z0-9-]+)$/.exec(request.url ?? '');
  if (request.method !== 'PATCH' || !path) return respond(response, 404, { error: 'Route not found' });
  const token = /^Bearer ([a-f0-9-]+)$/.exec(request.headers.authorization ?? '')?.[1];
  if (!token) return respond(response, 401, { error: 'Session required' });
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 256) return respond(response, 400, { error: 'Invalid status' });
  }
  let status;
  try { status = JSON.parse(body)?.status; }
  catch { return respond(response, 400, { error: 'Invalid status' }); }
  if (status !== 'open' && status !== 'done') return respond(response, 400, { error: 'Invalid status' });
  const [, workspaceId, itemId] = path;
  const { changes } = update.run(status, itemId, workspaceId, workspaceId, token);
  if (changes !== 1) return respond(response, 404, { error: 'Item not found' });
  return respond(response, 200, { itemId, status });
}

const server = createServer((request, response) => {
  void route(request, response).catch(() => respond(response, 500, { error: 'Operation failed' }));
});
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  console.log(`Workspace board listening on 127.0.0.1:${port}`);
  process.send?.({ port });
});
process.on('disconnect', () => server.close(() => db.close()));

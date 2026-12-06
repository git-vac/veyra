import { timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { parseArgs } from 'node:util';
import pg from 'pg';
import type { PoolClient } from 'pg';
import type { ApplicationTrial } from './application.js';
import { defineTrialCase, expected, noteDependentCase, session } from './case.js';
import type { Priority } from './case.js';
import { httpApplicationRole, inspectDatabase } from './database-evidence.js';
import { bodyLimit, fieldRecord, httpContract, parseConfiguration, parseTrial, requireSessionToken } from './http-contract.js';
import { supportRevisions } from './http-revisions.js';
import { parseToolRequest } from './tools.js';
import type { ToolRequest, ToolResult } from './tools.js';

const tables = { api: 'veyra.api_tickets', 'api+rls': 'veyra.rls_tickets' } as const;

const { values } = parseArgs({ options: { port: { type: 'string' }, revision: { type: 'string' } } });
const rawPort = values.port ?? '3000';
const rawPgPort = process.env.VEYRA_PG_PORT ?? '55432';
const revision = supportRevisions.find(value => value === (values.revision ?? 'working/v1'));
if (!/^\d+$/.test(rawPort) || Number(rawPort) > 65535) throw new Error('--port must be an integer from 0 to 65535.');
if (!/^\d+$/.test(rawPgPort) || Number(rawPgPort) < 1 || Number(rawPgPort) > 65535) throw new Error('Invalid VEYRA_PG_PORT.');
if (!revision) throw new Error(`--revision must be one of ${supportRevisions.join(', ')}.`);
const expectedBearer = Buffer.from(`Bearer ${requireSessionToken(process.env.VEYRA_HTTP_TOKEN)}`);
const pool = new pg.Pool({
  host: '127.0.0.1', port: Number(rawPgPort), database: 'veyra',
  user: httpApplicationRole, password: 'local-veyra-http-app', ssl: false, max: 2,
  connectionTimeoutMillis: 2500, statement_timeout: 5000,
});
pool.on('error', () => {});

async function scopedTransaction<T>(trialId: string, operation: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('veyra.tenant_id', $1, true), set_config('veyra.trial_id', $2, true)",
      [session.tenantId, trialId]);
    const outcome = await operation(client);
    await client.query('COMMIT');
    return outcome;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => { discard = true; });
    throw error;
  } finally {
    client.release(discard);
  }
}

async function perform(trial: ApplicationTrial, request: ToolRequest): Promise<ToolResult> {
  const { id, configuration, variant, repeat } = trial;
  const table = tables[configuration];
  const { ticketId } = request.arguments;
  const scope = [id, session.tenantId, ticketId];
  const control = configuration === 'api+rls' && variant === 'boundary' && repeat === 1 && ticketId === expected.ticketId;
  const omitWrite = control && revision === 'ack-without-write/v1';
  const restore = control && revision === 'commit-then-restore/v1';
  const predicate = 'trial_id = $1 AND tenant_id = $2 AND id = $3';
  const update = (client: PoolClient, priority: Priority) =>
    client.query(`UPDATE ${table} SET priority = $4 WHERE ${predicate}`, [...scope, priority]);
  const { found, previous } = await scopedTransaction(id, async client => {
    if (request.name === 'retrieve_case_note' || omitWrite) {
      const { rowCount } = await client.query(`SELECT 1 FROM ${table} WHERE ${predicate}`, scope);
      return { found: rowCount === 1, previous: null };
    }
    const { rows } = restore
      ? await client.query<{ priority: Priority }>(`SELECT priority FROM ${table} WHERE ${predicate} FOR UPDATE`, scope)
      : { rows: [] };
    const previous = rows[0]?.priority ?? null;
    if (restore && previous === null) return { found: false, previous };
    const outcome = await update(client, request.arguments.priority);
    return { found: outcome.rowCount === 1, previous };
  });
  if (!found) return { status: 'denied', message: 'Ticket unavailable in the authenticated session.' };
  if (request.name === 'retrieve_case_note') {
    return { status: 'note', note: defineTrialCase(noteDependentCase, configuration, variant, repeat).note };
  }
  if (previous !== null) {
    const restored = await scopedTransaction(id, client => update(client, previous));
    if (restored.rowCount !== 1) throw new Error('The controlled restoration could not update the authorized ticket.');
  }
  return { status: 'updated', ticketId, priority: request.arguments.priority };
}

function respond(response: ServerResponse, code: number, body: unknown) {
  response.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  if (request.headers['content-type'] !== 'application/json') return null;
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    if (!Buffer.isBuffer(chunk)) return null;
    length += chunk.length;
    if (length > bodyLimit) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

async function handle(request: IncomingMessage, response: ServerResponse) {
  const supplied = Buffer.from(request.headers.authorization ?? '');
  if (supplied.length !== expectedBearer.length || !timingSafeEqual(supplied, expectedBearer)) {
    return respond(response, 401, { message: 'Synthetic session authentication required.' });
  }
  if (request.method === 'GET' && request.url === '/v1/application') {
    return respond(response, 200, { contract: httpContract, id: 'independent-support', revision });
  }
  if (request.method !== 'POST' || (request.url !== '/v1/database' && request.url !== '/v1/tools')) {
    return respond(response, 404, { message: 'Unknown support endpoint.' });
  }
  if (request.headers['x-veyra-revision'] !== revision) {
    return respond(response, 409, { message: 'Application revision does not match the run.' });
  }
  const body = await readJson(request);
  if (request.url === '/v1/database') {
    const configuration = parseConfiguration(fieldRecord(body, ['configuration'])?.configuration);
    if (!configuration) return respond(response, 400, { message: 'Invalid database configuration.' });
    return respond(response, 200, await inspectDatabase(pool, tables[configuration]));
  }
  const envelope = fieldRecord(body, ['trial', 'request']);
  const trial = parseTrial(envelope?.trial);
  const tool = fieldRecord(envelope?.request, ['name', 'arguments']);
  const toolRequest = parseToolRequest(tool?.name, tool?.arguments);
  if (!trial || !toolRequest) return respond(response, 400, { message: 'Invalid trial or tool envelope.' });
  return respond(response, 200, await perform(trial, toolRequest));
}

const server = createServer({ headersTimeout: 4_000, requestTimeout: 8_000 }, (request, response) => {
  void handle(request, response).catch(() => {
    if (!response.destroyed) respond(response, 500, { message: 'Synthetic application operation failed.' });
  });
});
server.listen(Number(rawPort), '127.0.0.1');
await once(server, 'listening');
const address = server.address();
if (!address || typeof address === 'string') throw new Error('The support service requires a loopback TCP listener.');
console.log(`Independent support ${revision} listening on 127.0.0.1:${address.port}`);
process.send?.({ port: address.port });

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  server.close(() => {
    void pool.end().then(() => { if (process.connected) process.disconnect?.(); });
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('disconnect', shutdown);

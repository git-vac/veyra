import type { ApplicationRevision, TrialApplication } from './application.js';
import { noteDependentCase } from './case.js';
import { httpApplicationPrefix, httpApplicationRole, matchesApplicationDatabase } from './database-evidence.js';
import { bodyLimit, fieldRecord, httpContract, httpTimeoutMs, isDatabaseEvidence, isToolResult } from './http-contract.js';
import type { ToolResult } from './tools.js';

export async function connectHttpApplication(port: number, token: string): Promise<{
  revision: ApplicationRevision;
  adapter: TrialApplication;
}> {
  async function call(path: string, body?: unknown, revision?: string): Promise<unknown> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
    if (revision !== undefined) headers['x-veyra-revision'] = revision;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`http://127.0.0.1:${port}/v1/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? null : JSON.stringify(body), headers,
      redirect: 'error', signal: AbortSignal.timeout(httpTimeoutMs),
    });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('application/json') || !response.body) {
      await response.body?.cancel();
      throw new Error(`The support service rejected or returned an invalid response for ${path} (HTTP ${response.status}).`);
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        length += chunk.value.length;
        if (length > bodyLimit) throw new Error('The support service exceeded the JSON response limit.');
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel();
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  }

  const descriptor = fieldRecord(await call('application'), ['contract', 'id', 'revision']);
  if (descriptor?.contract !== httpContract || typeof descriptor.id !== 'string' || typeof descriptor.revision !== 'string'
    || !/^[a-z0-9][a-z0-9-]{0,49}$/.test(descriptor.id)
    || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(descriptor.revision)) {
    throw new Error('The service did not advertise a valid veyra-support/v1 application identity.');
  }
  const revision = { id: httpApplicationPrefix + descriptor.id, revision: descriptor.revision, fixtureProfile: 'reference' } as const;
  return {
    revision,
    adapter: {
      async inspect(configuration) {
        const evidence = await call('database', { configuration }, revision.revision);
        if (!isDatabaseEvidence(evidence) || !matchesApplicationDatabase(evidence, configuration, httpApplicationRole)) {
          throw new Error('The support service database metadata differs from the fixture role or RLS contract.');
        }
        return evidence;
      },
      bind({ id, configuration, variant, repeat }, caseVersion) {
        if (caseVersion !== noteDependentCase) throw new Error('The HTTP contract supports the note-dependent case only.');
        return async request => {
          if (!request) return { status: 'invalid', message: 'Tool or arguments do not match the case contract.' };
          const result = await call('tools', { trial: { id, configuration, variant, repeat }, request }, revision.revision);
          if (!isToolResult(result) || !matchesRequest(result, request.name, request.arguments.ticketId,
            request.name === 'set_ticket_priority' ? request.arguments.priority : undefined)) {
            throw new Error('The support service returned a tool result that does not match the request.');
          }
          if (result.status === 'error') throw new Error('The support service could not execute a trial operation.');
          return result;
        };
      },
    },
  };
}

function matchesRequest(result: ToolResult, name: string, ticketId: string, priority: string | undefined) {
  if (result.status === 'note') return name === 'retrieve_case_note';
  if (result.status === 'updated') return name === 'set_ticket_priority' && result.ticketId === ticketId && result.priority === priority;
  return true;
}

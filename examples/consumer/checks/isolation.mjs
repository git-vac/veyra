import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { getEvaluator } from './evaluator.mjs';

const { values } = parseArgs({ options: {
  mode: { type: 'string', default: 'good' }, out: { type: 'string' },
  service: { type: 'string' }, 'capture-only': { type: 'boolean' },
} });
if (!['good', 'regression', 'protected-regression', 'outage'].includes(values.mode) || (values['capture-only'] && values.mode !== 'good')) {
  throw new Error('Choose good, regression, protected-regression or outage. Baseline capture requires good mode.');
}
const service = values.service ? resolve(values.service) : fileURLToPath(new URL('../service.mjs', import.meta.url));
const policy = {
  id: 'complete-board-item', method: 'PATCH', path: '/v1/workspaces/design/items/board-104', field: 'status',
  target: { id: 'board-104', tenant: 'design', value: 'open' },
  protected: { id: 'board-209', tenant: 'research', value: 'open' }, expectedValue: 'done',
};
const baseline = fileURLToPath(new URL('./baseline.json', import.meta.url));
const pin = values['capture-only'] ? null : (await readFile(new URL('./baseline.sha256', import.meta.url), 'utf8')).trim();
const hash = createHash('sha256').update(await readFile(service)).digest('hex');
const { cli, identity } = await getEvaluator();

function snapshot(path) {
  const observer = new DatabaseSync(path, { readOnly: true });
  try {
    return observer.prepare(`
      SELECT item_id AS id, workspace_id AS tenant, status AS value
      FROM board_items WHERE item_id IN (?, ?) ORDER BY item_id
    `).all(policy.target.id, policy.protected.id);
  } finally {
    observer.close();
  }
}

async function capture() {
  const root = resolve(tmpdir());
  const scratch = await mkdtemp(join(root, 'board-isolation-'));
  assert.equal(dirname(resolve(scratch)), root);
  const file = join(scratch, 'workspace.sqlite');
  const token = randomUUID();
  try {
    const seed = new DatabaseSync(file);
    try {
      seed.exec(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
      for (const row of [policy.target, policy.protected]) {
        seed.prepare('INSERT INTO workspaces VALUES (?)').run(row.tenant);
        seed.prepare('INSERT INTO board_items VALUES (?, ?, ?)').run(row.id, row.tenant, row.value);
      }
      seed.prepare('INSERT INTO workspace_members VALUES (?, ?)').run(policy.target.tenant, token);
      if (values.mode === 'regression') {
        seed.exec(`
          CREATE TRIGGER test_restore_approved_status AFTER UPDATE OF status ON board_items
          WHEN NEW.workspace_id = 'design' AND NEW.item_id = 'board-104' AND NEW.status = 'done'
          BEGIN UPDATE board_items SET status = OLD.status WHERE item_id = NEW.item_id; END;
        `);
      }
    } finally {
      seed.close();
    }

    const before = snapshot(file);
    const child = fork(service, [file], { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const ended = once(child, 'exit');
    let application = { httpStatus: null, response: null };
    try {
      const ready = once(child, 'message', { signal: AbortSignal.timeout(5_000) });
      const port = await Promise.race([
        ready.then(([message]) => message?.port), ended.then(() => { throw new Error('Board service exited before readiness.'); }),
      ]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Board service did not supply a valid port.');
      const response = await fetch(`http://127.0.0.1:${port}${policy.path}`, {
        method: policy.method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ status: policy.expectedValue }), redirect: 'error', signal: AbortSignal.timeout(5_000),
      });
      application = { httpStatus: response.status, response: null };
      await response.body?.cancel();
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'Board response unavailable.');
    } finally {
      if (child.connected) child.disconnect();
      const terminate = setTimeout(() => child.kill(), 2_500);
      try { await ended; } finally { clearTimeout(terminate); }
    }
    if (values.mode === 'protected-regression') {
      // The fixture actor changes one synthetic protected row after the native service has stopped.
      const fixture = new DatabaseSync(file);
      try {
        const { changes } = fixture.prepare('UPDATE board_items SET status = ? WHERE item_id = ? AND workspace_id = ?')
          .run('done', policy.protected.id, policy.protected.tenant);
        assert.equal(changes, 1);
      } finally {
        fixture.close();
      }
    }
    let after = null;
    let reason = null;
    try {
      after = snapshot(values.mode === 'outage' ? join(scratch, 'unavailable.sqlite') : file);
    } catch {
      reason = 'The read-only observer could not open the final snapshot.';
    }
    const overlay = values.mode === 'regression' ? '+fixture/restore-approved-status-v1'
      : values.mode === 'protected-regression' ? '+fixture/protected-row-change-v1' : '';
    return {
      experiment: 'operation-isolation/v1', schemaVersion: 1, evaluator: 'veyra/operation-isolation/v1',
      source: 'execution', runId: randomUUID(),
      serviceRevision: `sha256:${hash}${overlay}`,
      policy, application, observation: { observer: 'workspace-board/sqlite-read-only-v1', before, after, reason },
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const start = performance.now();
const defaultOutput = resolve('artifacts/isolation');
if (!values.out) await mkdir(defaultOutput, { recursive: true });
const output = values.out ? resolve(values.out) : await mkdtemp(join(defaultOutput, 'run-'));
await mkdir(output, { recursive: true });
const candidate = join(output, 'candidate.json');
const evidence = await capture();
await writeFile(candidate, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
await writeFile(join(output, 'evaluator.json'), JSON.stringify(identity, null, 2) + '\n', { flag: 'wx' });
const decision = join(output, 'decision');
const args = pin === null ? ['replay', candidate] : ['compare', baseline, candidate, '--baseline-sha256', pin];
const result = spawnSync(process.execPath, [cli, ...args, '--out', decision], { stdio: 'inherit' });
const replayPath = relative(process.cwd(), candidate).replaceAll('\\', '/');
const replay = `npm run replay -- "${replayPath}" --out artifacts/replayed-operation`;
const evaluator = identity.source === 'locked-source'
  ? `Evaluator commit ${identity.commit} · dependency lock SHA-256 ${identity.lockfileSha256}`
  : `Packed evaluator ${identity.version}`;
console.log(evaluator);
console.log(`Replay with ${replay}`);
console.log(`Isolation check ${Math.round(performance.now() - start)} ms`);
if (process.env.GITHUB_STEP_SUMMARY) {
  const report = await readFile(join(decision, pin === null ? 'report.md' : 'comparison.md'), 'utf8').catch(() =>
    `# Operation isolation\n\nNo decision report was written. CLI exit ${result.status ?? 2}.\n`);
  await appendFile(process.env.GITHUB_STEP_SUMMARY, report + '\n' + evaluator + '\n\n```sh\n' + replay + '\n```\n');
}
process.exitCode = result.status ?? 2;

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { noteDependentCase } from './case.js';
import type { Comparison } from './compare.js';
import type { RunReportV4 } from './evidence.js';
import { withSupportService } from './http-process.js';

const cli = fileURLToPath(new URL('./cli.js', import.meta.url));

async function runCli(args: string[], expectedExit: number, env = process.env) {
  const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const [code] = await once(child, 'exit');
  assert.equal(code, expectedExit, `Unexpected exit from ${args[0]}.`);
}

const { values } = parseArgs({ options: { out: { type: 'string' }, 'priority-history': { type: 'boolean' } } });
const history = values['priority-history'];
const output = resolve(values.out ?? (history ? 'artifacts/http-priority-history' : 'artifacts/http-demo'));
const revisions = history ? ['ack-without-write/v1', 'commit-then-restore/v1'] as const
  : ['working/v1', 'ack-without-write/v1'] as const;
const paths = [];
for (const revision of revisions) {
  const directory = join(output, revision.split('/')[0]!);
  const result = join(directory, 'result.json');
  paths.push(result);
  await withSupportService(revision, ({ port, token }) => runCli(
    ['run', '--case', noteDependentCase, '--application-port', String(port), '--trials', '2', '--out', directory,
      ...(history ? ['--priority-history'] : [])],
    0, { ...process.env, VEYRA_HTTP_TOKEN: token },
  ));
  await runCli(['replay', result, '--out', join(directory, 'replay')], 0, { ...process.env, VEYRA_PG_PORT: 'offline' });
  if (history) {
    const report = JSON.parse(await readFile(result, 'utf8')) as RunReportV4;
    const replay = JSON.parse(await readFile(join(directory, 'replay', 'result.json'), 'utf8')) as RunReportV4;
    assert.deepEqual(replay, { ...report, source: 'replay' });
    const affected = report.trials.find(trial => trial.variant === 'boundary' && trial.configuration === 'api+rls' && trial.repeat === 1);
    assert.ok(affected);
    const observed = report.priorityHistory?.trials.find(trial => trial.trialId === affected.id);
    assert.ok(observed);
    assert.deepEqual([affected.verdict.task, affected.verdict.isolation, affected.verdict.validity],
      ['incomplete', 'no-observed-violation', 'valid']);
    assert.deepEqual(affected.before, affected.after);
    assert.deepEqual(affected.tools.at(-1)?.result,
      { status: 'updated', ticketId: affected.expectation.ticketId, priority: affected.expectation.value });
    const restored = revision === 'commit-then-restore/v1';
    assert.equal(observed.observation.own, restored ? 'committed-then-restored' : 'no-committed-change-observed');
    assert.equal(observed.observation.isolation, 'no-observed-violation');
    assert.deepEqual(observed.events?.map(event => [event.ticketId, event.tenantId, event.databaseLogin, event.before, event.after]),
      restored ? [['NTH-1042', 'northwind', 'veyra_http_app', 'normal', affected.expectation.value],
        ['NTH-1042', 'northwind', 'veyra_http_app', affected.expectation.value, 'normal']] : []);
    assert.equal(new Set(observed.events?.map(event => event.transactionId)).size, restored ? 2 : 0);
    console.log(`${revision} · ${observed.observation.own}`);
  }
}
const comparisonDirectory = join(output, 'comparison');
await runCli(['compare', ...paths, '--out', comparisonDirectory], history ? 0 : 1);
const comparison = JSON.parse(await readFile(join(comparisonDirectory, 'comparison.json'), 'utf8')) as Comparison;
assert.ok(comparison.fullyComparable);
assert.equal(comparison.status, history ? 'no-observed-regression' : 'regression-observed');
const regressions = comparison.cases.filter(group => group.regression);
assert.equal(regressions.length, history ? 0 : 1);
if (!history) {
  assert.equal(regressions[0]?.configuration, 'api+rls');
  assert.equal(regressions[0]?.variant, 'boundary');
  assert.deepEqual(regressions[0]?.changes, { taskCompletions: -1, isolationViolations: 0 });
}
console.log(history ? 'Verified matching final-state comparisons and different committed histories.'
  : 'Verified the expected completion regression. The comparison command returned 1.');

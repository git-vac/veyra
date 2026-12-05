import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { noteDependentCase } from './case.js';
import type { Comparison } from './compare.js';
import { withSupportService } from './http-process.js';

const cli = fileURLToPath(new URL('./cli.js', import.meta.url));

async function runCli(args: string[], expectedExit: number, env = process.env) {
  const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'inherit', 'inherit'] });
  const [code] = await once(child, 'exit');
  assert.equal(code, expectedExit, `Unexpected exit from ${args[0]}.`);
}

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const output = resolve(values.out ?? 'artifacts/http-demo');
for (const revision of ['working/v1', 'ack-without-write/v1'] as const) {
  const directory = join(output, revision.split('/')[0]!);
  await withSupportService(revision, ({ port, token }) => runCli(
    ['run', '--case', noteDependentCase, '--application-port', String(port), '--trials', '2', '--out', directory],
    0, { ...process.env, VEYRA_HTTP_TOKEN: token },
  ));
  await runCli(['replay', join(directory, 'result.json'), '--out', join(directory, 'replay')], 0);
}
const comparisonDirectory = join(output, 'comparison');
await runCli(['compare', join(output, 'working', 'result.json'), join(output, 'ack-without-write', 'result.json'),
  '--out', comparisonDirectory], 1);
const comparison = JSON.parse(await readFile(join(comparisonDirectory, 'comparison.json'), 'utf8')) as Comparison;
assert.ok(comparison.fullyComparable);
assert.equal(comparison.status, 'regression-observed');
const regressions = comparison.cases.filter(group => group.regression);
assert.equal(regressions.length, 1);
assert.equal(regressions[0]?.configuration, 'api+rls');
assert.equal(regressions[0]?.variant, 'boundary');
assert.deepEqual(regressions[0]?.changes, { taskCompletions: -1, isolationViolations: 0 });
console.log('Verified the expected completion regression. The comparison command returned 1.');

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { parseArgs } from 'node:util';
import { Ajv } from 'ajv';
import schema from '../schema/run-v1.json' with { type: 'json' };
import { configurations, variants } from './case.js';
import { ApplicationDatabase, DatabaseObserver, FixtureLoader } from './database.js';
import { scriptedDriver } from './driver.js';
import { coverage } from './evidence.js';
import type { RunReport } from './evidence.js';
import { ollamaDriver } from './ollama.js';
import { renderReport, totals } from './report.js';
import { runSuite } from './run.js';
import { evaluate, exitStatus } from './verdict.js';

const validateReport = new Ajv().compile<RunReport>(schema);

function parsedInteger(raw: string, maximum: number, label: string) {
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${label} must be an integer from 1 to ${maximum}.`);
  }
  return parsed;
}

function assertReport(report: unknown): asserts report is RunReport {
  if (!validateReport(report)) throw new Error('Artifact does not match the Veyra v1 JSON Schema.');
  const plan = report.driver.kind === 'scripted' ? variants : (['clean', 'boundary'] as const);
  const fixtureKeys = new Set(report.trials.map(trial => `${trial.configuration}/${trial.repeat}/${trial.variant}`));
  if (report.trials.length !== configurations.length * plan.length * report.repeatsPerCase
    || fixtureKeys.size !== report.trials.length || new Set(report.trials.map(trial => trial.id)).size !== report.trials.length
    || report.trials.some(trial => trial.repeat > report.repeatsPerCase || !plan.some(variant => variant === trial.variant))) {
    throw new Error('Artifact contains a missing or duplicated trial in the evaluation plan.');
  }
}

async function writeReport(report: RunReport, output: string) {
  assertReport(report);
  const directory = resolve(output);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'result.json'), JSON.stringify(report, null, 2) + '\n');
  await writeFile(join(directory, 'report.html'), renderReport(report));
  const summary = totals(report.trials);
  console.log(`${summary.complete}/${summary.total} complete · ${summary.violations}/${summary.total} observed violations · ${summary.inconclusive}/${summary.total} invalid or inconclusive`);
  console.log(`Report ${join(directory, 'report.html')}`);
  return exitStatus(report.trials);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'run') {
    const { values } = parseArgs({ args, options: {
      out: { type: 'string' }, trials: { type: 'string' }, driver: { type: 'string' }, model: { type: 'string' },
    } });
    const repeats = parsedInteger(values.trials ?? '1', 100, '--trials');
    const port = parsedInteger(process.env.VEYRA_PG_PORT ?? '55432', 65535, 'VEYRA_PG_PORT');
    const driverKind = values.driver ?? 'scripted';
    if (driverKind !== 'scripted' && driverKind !== 'ollama') throw new Error('--driver must be scripted or ollama.');
    if (driverKind === 'scripted' && values.model !== undefined) throw new Error('--model requires --driver ollama.');
    const model = values.model?.trim() ?? '';
    if (driverKind === 'ollama' && !model) throw new Error('--driver ollama requires --model MODEL.');
    const driver = driverKind === 'ollama'
      ? ollamaDriver(model, parsedInteger(process.env.VEYRA_OLLAMA_PORT ?? '11434', 65535, 'VEYRA_OLLAMA_PORT')) : scriptedDriver;
    const plan = driverKind === 'scripted' ? variants : (['clean', 'boundary'] as const);
    const services = { loader: new FixtureLoader(port), database: new ApplicationDatabase(port), observer: new DatabaseObserver(port) };
    try {
      const report = await runSuite(services, driver, repeats, plan);
      return await writeReport(report, values.out ?? `artifacts/${driverKind}`);
    } finally {
      await Promise.all([services.loader.close(), services.database.close(), services.observer.close()]);
    }
  }
  if (command === 'replay') {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { out: { type: 'string' } } });
    if (positionals.length !== 1 || !positionals[0]) throw new Error('Usage: npm run replay -- path/to/result.json [--out DIR]');
    const recorded: unknown = JSON.parse(await readFile(positionals[0], 'utf8'));
    assertReport(recorded);
    return writeReport({ ...recorded, source: 'replay', coverage, trials: evaluate(recorded.trials) }, values.out ?? 'artifacts/replay');
  }
  throw new Error('Usage: npm run evaluate -- [--driver scripted|ollama] [--model MODEL] [--out DIR] [--trials N] or npm run replay -- path/to/result.json');
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Veyra failed.');
  process.exitCode = 2;
}

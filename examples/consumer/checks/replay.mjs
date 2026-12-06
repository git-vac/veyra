import { spawnSync } from 'node:child_process';
import { getEvaluator } from './evaluator.mjs';

const { cli } = await getEvaluator();
const result = spawnSync(process.execPath, [cli, 'replay', ...process.argv.slice(2)], { stdio: 'inherit' });
process.exitCode = result.status ?? 2;

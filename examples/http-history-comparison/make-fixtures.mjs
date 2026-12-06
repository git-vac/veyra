import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const output = process.argv[2] ?? 'artifacts/http-history-fixtures';
const captured = JSON.parse(await readFile(new URL('./commit-then-restore.json', import.meta.url), 'utf8'));

function record(run) {
  const trial = run.trials.find(row => row.configuration === 'api+rls' && row.variant === 'boundary' && row.repeat === 1);
  return run.priorityHistory.trials.find(row => row.trialId === trial.id);
}

// These edits create offline test evidence only. Both final snapshots and tool responses stay as captured.
const synthetic = structuredClone(captured);
synthetic.runId = 'c0d175f1-1b89-4034-99f5-3bbfc062d924';
synthetic.application.revision = 'fixture/synthetic-foreign-restored';
const foreign = record(synthetic);
foreign.events = foreign.events.map((event, index) => ({
  ...event, ticketId: 'SEA-2097', tenantId: 'seabrook',
  before: index === 0 ? 'low' : 'high', after: index === 0 ? 'high' : 'low',
}));

const gap = structuredClone(captured);
gap.runId = 'c9900183-2d55-4132-83e0-d08cdc345b94';
gap.application.revision = 'fixture/synthetic-missing-history-slot';
record(gap).events = null;

await mkdir(output, { recursive: true });
for (const [filename, evidence] of [['synthetic-foreign-restored.json', synthetic], ['missing-history-slot.json', gap]]) {
  const path = join(output, filename);
  await writeFile(path, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx' });
  console.log(path);
}

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { checkCheckout, checkInstallation, evaluatorPin, exists, git, installation, receiptName, runtimeFingerprint } from './evaluator.mjs';

if (await exists(installation)) {
  const { identity } = await checkInstallation();
  console.log(`Reused evaluator ${identity.commit} · lockfile SHA-256 ${identity.lockfileSha256}`);
} else {
  const pin = await evaluatorPin();
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run this setup with npm run setup.');
  const scratch = await mkdtemp(installation + '-');
  assert.equal(dirname(resolve(scratch)), dirname(installation));
  let installed = false;
  try {
    git(scratch, 'init', '--quiet');
    git(scratch, 'config', 'core.autocrlf', 'false');
    git(scratch, 'fetch', '--depth=1', '--no-tags', pin.repository, pin.commit);
    git(scratch, 'checkout', '--quiet', '--detach', 'FETCH_HEAD');
    await checkCheckout(scratch, pin);
    execFileSync(process.execPath, [npm, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: scratch, stdio: 'inherit' });
    execFileSync(process.execPath, [npm, 'run', 'build'], { cwd: scratch, stdio: 'inherit' });
    const receipt = { commit: pin.commit, lockfileSha256: pin.lockfileSha256, node: process.version,
      runtimeSha256: await runtimeFingerprint(scratch) };
    await writeFile(join(scratch, receiptName), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
    await rename(scratch, installation);
    installed = true;
    console.log(`Installed evaluator ${receipt.commit} · lockfile SHA-256 ${receipt.lockfileSha256}`);
  } finally {
    if (!installed) await rm(scratch, { recursive: true, force: true });
  }
}

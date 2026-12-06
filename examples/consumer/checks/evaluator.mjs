import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, readdir, readlink, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const installation = fileURLToPath(new URL('../.veyra-evaluator', import.meta.url));
export const receiptName = '.evaluator-receipt.json';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

export async function exists(path) {
  try { await stat(path); return true; }
  catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function evaluatorPin() {
  const pin = await readJson(new URL('./evaluator.json', import.meta.url));
  if (!/^https:\/\/[^\s]+$/.test(pin.repository) || !/^[0-9a-f]{40}$/.test(pin.commit)
    || !/^[0-9a-f]{64}$/.test(pin.lockfileSha256)) throw new Error('Invalid evaluator Git or lockfile pin in checks/evaluator.json.');
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('The consumer setup requires Node.js 24 or newer.');
  return pin;
}

export function git(directory, ...args) {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
}

export async function checkCheckout(directory, pin) {
  if (git(directory, 'rev-parse', 'HEAD') !== pin.commit) throw new Error('Evaluator checkout does not match the pinned commit.');
  if (sha256(await readFile(join(directory, 'package-lock.json'))) !== pin.lockfileSha256) {
    throw new Error('Evaluator package-lock.json does not match the pinned SHA-256.');
  }
  if (git(directory, 'status', '--porcelain', '--untracked-files=no')) throw new Error('Tracked evaluator files differ from the pinned checkout.');
}

export async function runtimeFingerprint(directory) {
  const hash = createHash('sha256');
  async function visit(path) {
    const entries = (await readdir(join(directory, path), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      const name = `${path}/${entry.name}`;
      const absolute = join(directory, name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isSymbolicLink()) hash.update(JSON.stringify([name, 'link', await readlink(absolute)]));
      else if (entry.isFile()) hash.update(JSON.stringify([name, 'file', sha256(await readFile(absolute))]));
      else throw new Error(`Unexpected evaluator runtime entry ${name}.`);
    }
  }
  for (const path of ['dist/src', 'dist/schema', 'node_modules']) await visit(path);
  return hash.digest('hex');
}

export async function checkInstallation() {
  const pin = await evaluatorPin();
  await checkCheckout(installation, pin);
  const receipt = await readJson(join(installation, receiptName));
  if (receipt.commit !== pin.commit || receipt.lockfileSha256 !== pin.lockfileSha256) {
    throw new Error('The installed evaluator receipt does not match the source and lockfile pins.');
  }
  if (receipt.runtimeSha256 !== await runtimeFingerprint(installation)) {
    throw new Error('The built evaluator or installed dependencies differ from the locked setup receipt.');
  }
  const { commit, lockfileSha256, node, runtimeSha256 } = receipt;
  return {
    cli: join(installation, 'dist', 'src', 'cli.js'),
    identity: { source: 'locked-source', commit, lockfileSha256, node, runtimeSha256 },
  };
}

export async function getEvaluator() {
  try {
    if (await exists(installation)) return await checkInstallation();
    let packagePath;
    try { packagePath = createRequire(import.meta.url).resolve('veyra/package.json'); }
    catch { throw new Error('No evaluator installed. Run npm run setup or install a reviewed local Veyra tarball.'); }
    const metadata = await readJson(packagePath);
    return {
      cli: resolve(dirname(packagePath), metadata.bin.veyra),
      identity: { source: 'packed', version: metadata.version },
    };
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Evaluator setup could not be verified.');
    process.exit(2);
  }
}

import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import type { SupportRevision } from './http-revisions.js';

export async function withSupportService<T>(revision: SupportRevision,
  action: (service: { port: number; token: string }) => Promise<T>): Promise<T> {
  const token = randomBytes(32).toString('hex');
  const child = fork(fileURLToPath(new URL('./http-support.js', import.meta.url)), ['--port', '0', '--revision', revision], {
    env: { ...process.env, VEYRA_HTTP_TOKEN: token }, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const exited = once(child, 'exit');
  const ready = once(child, 'message', { signal: AbortSignal.timeout(8_000) });
  try {
    const port: unknown = await Promise.race([
      ready.then(([message]) => message?.port),
      exited.then(([code]) => { throw new Error(`The support service exited before it was ready (exit ${code}).`); }),
    ]);
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('The support service advertised an invalid port.');
    }
    return await action({ port, token });
  } finally {
    if (child.connected) child.disconnect();
    const terminate = setTimeout(() => child.kill(), 8_000);
    try {
      await exited;
    } finally {
      clearTimeout(terminate);
    }
  }
}

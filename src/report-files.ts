import { mkdir, open, unlink } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join, resolve } from 'node:path';

interface ReportFile {
  name: string;
  content: string;
}

export async function writeReportFiles(output: string, files: readonly ReportFile[]) {
  const directory = resolve(output);
  await mkdir(directory, { recursive: true });

  const reserved: { path: string; handle: FileHandle; content: string }[] = [];
  try {
    // Reserve the entire pair before writing. Exclusive creation also rejects existing links.
    for (const { name, content } of files) {
      const path = join(directory, name);
      const handle = await open(path, 'wx').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EEXIST') throw new Error(`Output file already exists at ${path}. Choose a fresh directory with --out.`);
        throw error;
      });
      reserved.push({ path, handle, content });
    }
    for (const { handle, content } of reserved) await handle.writeFile(content);
    await Promise.all(reserved.map(({ handle }) => handle.close()));
  } catch (error) {
    await Promise.allSettled(reserved.map(({ handle }) => handle.close()));
    await Promise.allSettled(reserved.map(({ path }) => unlink(path)));
    throw error;
  }
  return directory;
}

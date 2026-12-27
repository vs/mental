import * as fs from "node:fs/promises";
import { vi } from "vitest";

/**
 * Folders whose path is answered by the function they are mapped to. The test
 * file mocks `node:fs/promises` as a spy.
 */
export async function silentFolders() {
  const disk = await vi.importActual<typeof fs>("node:fs/promises");
  const silent = new Map<unknown, () => Promise<string>>();
  vi.mocked(fs.realpath).mockImplementation(
    ((path: string, encoding: "buffer") =>
      silent.get(path)?.() ??
      disk.realpath(path, encoding)) as typeof fs.realpath,
  );
  return silent;
}

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import found from "./tools.json" with { type: "json" };

interface Build {
  url: string;
  bytes: number;
  sha256: string;
}

export interface Tool {
  version: string;
  /** By the system and processor, as Node names them. */
  builds: Record<string, Build>;
}

/** The programs that development and the tests run. */
export const tools: Record<string, Tool> = found;

const LIMIT_MS = 5 * 60 * 1000;

/**
 * Downloads a tool unless it's there, and gives the path of its program. What
 * is downloaded is unpacked only if it's the file that was looked at before.
 */
export async function installTool(
  cache: string,
  name: string,
  { version, builds }: Tool,
  limitMs = LIMIT_MS,
): Promise<string> {
  const folder = join(cache, `${name}-${version}`);
  const program = join(folder, name);
  if (existsSync(program)) return program;
  const system = `${process.platform}-${process.arch}`;
  const build = builds[system];
  if (!build) throw new Error(`${name} ${version} has no build for ${system}`);
  const packed = await download(build, limitMs);
  await mkdir(cache, { recursive: true });
  const staging = await mkdtemp(join(cache, "unpacking-"));
  try {
    await unpack(packed, build.url, staging, name);
    await chmod(join(staging, name), 0o755);
    await rename(staging, folder).catch((error: unknown) => {
      const isInstalledMeanwhile = existsSync(program);
      if (isInstalledMeanwhile) return;
      throw new Error(
        `${folder} can't be made: ${error}. Delete it if it's there`,
      );
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return program;
}

async function download(
  { url, bytes, sha256 }: Build,
  limitMs: number,
): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(limitMs) });
  if (!response.ok || !response.body) {
    throw new Error(`${url} answered ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > bytes) break;
  }
  if (size !== bytes) {
    throw new Error(
      `${url} has ${size} bytes, not the ${bytes} it should have`,
    );
  }
  const packed = Buffer.concat(chunks);
  const sum = createHash("sha256").update(packed).digest("hex");
  if (sum !== sha256) {
    throw new Error(`${url} has the SHA-256 sum ${sum}, not ${sha256}`);
  }
  return packed;
}

/** One is an archive with a folder around the program, the other the program. */
async function unpack(
  packed: Buffer,
  url: string,
  folder: string,
  name: string,
): Promise<void> {
  if (!url.endsWith(".tar.gz")) {
    await writeFile(join(folder, name), gunzipSync(packed));
    return;
  }
  execFileSync("tar", ["-xzf", "-", "-C", folder, "--strip-components", "1"], {
    input: packed,
    timeout: LIMIT_MS,
  });
}

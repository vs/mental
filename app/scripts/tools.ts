import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import found from "../desktop/tools.json" with { type: "json" };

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
  if (!build) {
    const others = Object.keys(builds).join(" and ");
    throw new Error(
      `${name} ${version} has no build for ${system}, only for ${others}. Install the app on one of those, or add a build to app/desktop/tools.json.`,
    );
  }
  const packed = await download(build, limitMs).catch((error: unknown) => {
    throw new Error(
      `${build.url} can't be downloaded: ${error}. Check the network.`,
    );
  });
  const cantBePut = (error: unknown) => {
    throw new Error(
      `${name} can't be put in ${cache}: ${error}. Check the free space and that this folder can be written.`,
    );
  };
  const staging = await makeStaging(cache).catch(cantBePut);
  try {
    await unpack(packed, build.url, staging, name).catch(cantBePut);
    await rename(staging, folder).catch((error: unknown) => {
      const isInstalledMeanwhile = existsSync(program);
      if (isInstalledMeanwhile) return;
      throw new Error(
        `${folder} can't be made: ${error}. Delete it if it's there.`,
      );
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return program;
}

async function makeStaging(cache: string): Promise<string> {
  await mkdir(cache, { recursive: true });
  return mkdtemp(join(cache, "unpacking-"));
}

async function download(
  { url, bytes, sha256 }: Build,
  limitMs: number,
): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(limitMs) });
  if (!response.ok || !response.body) {
    throw new Error(`it answered ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > bytes) break;
  }
  if (size !== bytes) {
    throw new Error(`it has ${size} bytes, not the ${bytes} it should have`);
  }
  const packed = Buffer.concat(chunks);
  const sum = createHash("sha256").update(packed).digest("hex");
  if (sum !== sha256) {
    throw new Error(`it has the SHA-256 sum ${sum}, not ${sha256}`);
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
  const program = join(folder, name);
  if (url.endsWith(".tar.gz")) {
    const into = ["-C", folder, "--strip-components", "1"];
    execFileSync("tar", ["-xzf", "-", ...into], {
      input: packed,
      timeout: LIMIT_MS,
    });
  } else {
    await writeFile(program, gunzipSync(packed));
  }
  await chmod(program, 0o755);
}

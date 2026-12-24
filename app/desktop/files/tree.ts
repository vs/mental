import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Repository } from "../../host/contract.ts";
import { Failure, isMissing } from "../failure.ts";
import { run, userPath } from "../programs.ts";

/** Left out of a folder that Git doesn't manage, whose rules are unknown. */
const GENERATED_FOLDERS = [".venv", "target", "node_modules"];

/**
 * The repository's files without the ones Git ignores, as paths relative to it
 * in the order of their UTF-16 code units, accents composed (NFC). A symbolic
 * link is listed as a file and not followed.
 */
export async function listFiles(
  { path }: Repository,
  gitLimitMs = 30_000,
): Promise<string[]> {
  const files = await listWithGit(path, gitLimitMs);
  return [...new Set(files.map((file) => file.normalize("NFC")))].sort();
}

async function listWithGit(folder: string, limitMs: number): Promise<string[]> {
  const { code, stdout, stderr } = await run(
    "git",
    [
      "-c",
      "core.fsmonitor=false",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
    ],
    { cwd: folder, timeoutMs: limitMs, env: await gitEnvironment() },
  );
  if (/^fatal: not a git repository \(or any /m.test(stderr)) {
    return walk(folder);
  }
  if (code !== 0 || stderr.includes("could not open directory")) {
    throw new Failure({
      category: "unavailable",
      message: `Git can't list the files of ${folder}:\n${stderr.trim()}\nCorrect what Git names (a folder that can't be opened can also go into .gitignore), then list the files again.`,
    });
  }
  // Git tells no more of a submodule whose own .git is no repository.
  if (stdout === "./\0") return walk(folder);
  const entries = stdout.split("\0").slice(0, -1);
  const listed = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      found: await look(join(folder, entry)),
    })),
  );
  const files: string[] = [];
  for (const { entry, found } of listed) {
    if (found?.isDirectory()) {
      files.push(...(await listNested(folder, entry, limitMs)));
    } else if (found) files.push(entry);
  }
  return files;
}

/** Git gives a submodule or a repository inside this one as a folder. */
async function listNested(
  folder: string,
  entry: string,
  limitMs: number,
): Promise<string[]> {
  const nested = join(folder, entry);
  if (!(await look(join(nested, ".git")))) return [];
  return below(entry, await listWithGit(nested, limitMs));
}

async function gitEnvironment(): Promise<NodeJS.ProcessEnv> {
  const own = Object.entries(process.env).filter(
    ([name]) => !name.startsWith("GIT_"),
  );
  return {
    ...Object.fromEntries(own),
    PATH: await userPath(),
    LC_ALL: "C",
    GIT_NO_LAZY_FETCH: "1",
  };
}

async function walk(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (isMissing(error)) return [];
      throw unreadable(folder, error);
    },
  );
  const files = await Promise.all(
    entries.map(async (entry) => {
      const { name } = entry;
      if (name === ".git") return [];
      if (!entry.isDirectory()) return [name];
      if (GENERATED_FOLDERS.includes(name)) return [];
      return below(name, await walk(join(folder, name)));
    }),
  );
  return files.flat();
}

function below(folder: string, files: string[]): string[] {
  return files.map((file) => join(folder, file));
}

async function look(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw unreadable(path, error);
  }
}

function unreadable(path: string, error: unknown): Failure {
  return new Failure({
    category: "unavailable",
    message: `${path} can't be read: ${error}. Make it readable for you, then list the files again.`,
  });
}

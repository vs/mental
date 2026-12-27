import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { expect } from "vitest";

export function git(
  cwd: string,
  args: string[],
  input: string | Buffer = "",
): string {
  const identity = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
  return execFileSync("git", [...identity, ...args], {
    cwd,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    timeout: 30_000,
  });
}

/** Has Git track an empty file by the bytes of its name, on disk or not. */
export function track(repository: string, name: Buffer): void {
  const blob = git(repository, ["hash-object", "-w", "--stdin"]).trim();
  const entry = [Buffer.from(`100644 ${blob}\t`), name, Buffer.from("\n")];
  git(repository, ["update-index", "--index-info"], Buffer.concat(entry));
}

/** Tells whether the disk holds the file: one for UTF-8 only may refuse to. */
export async function trackAndWrite(
  repository: string,
  name: Buffer,
  text: string,
): Promise<boolean> {
  track(repository, name);
  const file = Buffer.concat([Buffer.from(`${repository}/`), name]);
  try {
    await writeFile(file, text);
    return true;
  } catch (error) {
    expect(error).toMatchObject({ code: "EILSEQ" });
    return false;
  }
}

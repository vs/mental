import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  constants,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { toolPath } from "../desktop/tools.ts";
import { installTool, type Tool, tools } from "../scripts/tools.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const PROGRAM = "#!/bin/sh\necho it runs\n";

let folder: string;
let server: Server;
let served: Buffer;
let status: number;
let asked: number;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mental-tools-"));
  served = gzipSync(PROGRAM);
  status = 200;
  asked = 0;
  server = createServer((_, response) => {
    asked += 1;
    response.writeHead(status).end(served);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
});

afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await rm(folder, { recursive: true });
});

const cache = () => join(folder, "cache");

/** A tool this computer has a build of, as the local server gives it. */
function tool(file = "rust-analyzer.gz"): Tool {
  const { port } = server.address() as AddressInfo;
  return {
    version: "1",
    builds: {
      [`${process.platform}-${process.arch}`]: {
        url: `http://127.0.0.1:${port}/${file}`,
        bytes: served.length,
        sha256: createHash("sha256").update(served).digest("hex"),
      },
    },
  };
}

async function tarOf(name: string): Promise<Buffer> {
  await mkdir(join(folder, "ty-build"));
  await writeFile(join(folder, "ty-build", name), PROGRAM, { mode: 0o755 });
  execFileSync("tar", ["-czf", "ty.tar.gz", "ty-build"], { cwd: folder });
  return readFile(join(folder, "ty.tar.gz"));
}

test.each([
  ["rust-analyzer", "rust-analyzer.gz"],
  ["ty", "ty.tar.gz"],
])("%s is downloaded once and can be run", async (name, file) => {
  if (name === "ty") served = await tarOf("ty");
  const path = await installTool(cache(), name, tool(file));
  expect(path).toBe(join(cache(), `${name}-1`, name));
  expect(execFileSync(path, { encoding: "utf8" })).toBe("it runs\n");
  expect(await installTool(cache(), name, tool(file))).toBe(path);
  expect(asked).toBe(1);
  expect(await readdir(cache())).toEqual([`${name}-1`]);
});

test("a file with another sum is refused and leaves nothing behind", async () => {
  const expected = tool();
  served = Buffer.from(served);
  served[served.length - 1] = 255 - Number(served.at(-1));
  await expect(installTool(cache(), "rust-analyzer", expected)).rejects.toThrow(
    /has the SHA-256 sum [0-9a-f]{64}, not [0-9a-f]{64}/,
  );
  await expect(stat(cache())).rejects.toThrow("ENOENT");
});

test.each([-1, 1])("a file %i bytes off is refused", async (more) => {
  const expected = tool();
  served =
    more < 0 ? served.subarray(0, -1) : Buffer.concat([served, Buffer.of(0)]);
  await expect(installTool(cache(), "rust-analyzer", expected)).rejects.toThrow(
    `bytes, not the ${served.length - more} it should have`,
  );
  await expect(stat(cache())).rejects.toThrow("ENOENT");
});

test.each([404, 204])("a server that answers %i is named", async (answer) => {
  status = answer;
  await expect(installTool(cache(), "rust-analyzer", tool())).rejects.toThrow(
    `/rust-analyzer.gz answered ${answer}`,
  );
});

test("a computer without a build is named", async () => {
  await expect(
    installTool(cache(), "ty", { version: "1", builds: {} }),
  ).rejects.toThrow(
    `ty 1 has no build for ${process.platform}-${process.arch}`,
  );
  await expect(stat(cache())).rejects.toThrow("ENOENT");
});

test("an archive without the program leaves nothing behind", async () => {
  served = await tarOf("other");
  await expect(installTool(cache(), "ty", tool("ty.tar.gz"))).rejects.toThrow(
    "ENOENT",
  );
  expect(await readdir(cache())).toEqual([]);
});

test("the tools the tests run are there, for both systems of CI", async () => {
  expect(Object.keys(tools)).toEqual(["ty", "rust-analyzer"]);
  for (const [name, { version, builds }] of Object.entries(tools)) {
    expect(Object.keys(builds)).toEqual(["darwin-arm64", "linux-x64"]);
    for (const { url, sha256 } of Object.values(builds)) {
      expect(url).toContain(`/${version}/${name}-`);
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const path = join(
      import.meta.dirname,
      "../node_modules/.cache/mental",
      `${name}-${version}`,
      name,
    );
    await expect(access(path, constants.X_OK)).resolves.toBeUndefined();
  }
  const ty = join("mental", `ty-${tools.ty?.version}`, "ty");
  expect(toolPath("ty").endsWith(ty), `the app runs ${ty}`).toBe(true);
});

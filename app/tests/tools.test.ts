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
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { toolPath } from "../desktop/tools.ts";
import { installTool, type Tool, tools } from "../scripts/tools.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const app = join(import.meta.dirname, "..");
const PROGRAM = "#!/bin/sh\necho it runs\n";

let folder: string;
let server: Server;
let served: Buffer;
let status: number;
let asked: number;
let answer: (response: ServerResponse) => void;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mental-tools-"));
  served = gzipSync(PROGRAM);
  status = 200;
  asked = 0;
  answer = (response) => response.writeHead(status).end(served);
  server = createServer((_, response) => {
    asked += 1;
    answer(response);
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
  execFileSync("tar", ["-czf", "ty.tar.gz", "ty-build"], {
    cwd: folder,
    timeout: 30_000,
  });
  return readFile(join(folder, "ty.tar.gz"));
}

test.each([
  ["rust-analyzer", "rust-analyzer.gz"],
  ["ty", "ty.tar.gz"],
])("%s is downloaded once and can be run", async (name, file) => {
  if (name === "ty") served = await tarOf("ty");
  const path = await installTool(cache(), name, tool(file));
  expect(path).toBe(join(cache(), `${name}-1`, name));
  expect(execFileSync(path, { encoding: "utf8", timeout: 30_000 })).toBe(
    "it runs\n",
  );
  expect(await installTool(cache(), name, tool(file))).toBe(path);
  expect(asked).toBe(1);
  expect(await readdir(cache())).toEqual([`${name}-1`]);
});

test("a file with another sum is refused and leaves nothing behind", async () => {
  const expected = tool();
  served = Buffer.from(served);
  served[served.length - 1] = 255 - Number(served.at(-1));
  await expect(installTool(cache(), "rust-analyzer", expected)).rejects.toThrow(
    /^http.*\/rust-analyzer\.gz can't be downloaded: Error: it has the SHA-256 sum [0-9a-f]{64}, not [0-9a-f]{64}\. Check the network\.$/,
  );
  await expect(stat(cache())).rejects.toThrow("ENOENT");
});

test.each([-1, 1])("a file %i bytes off is refused", async (more) => {
  const expected = tool();
  served =
    more < 0 ? served.subarray(0, -1) : Buffer.concat([served, Buffer.of(0)]);
  await expect(installTool(cache(), "rust-analyzer", expected)).rejects.toThrow(
    `bytes, not the ${served.length - more} it should have. Check the network.`,
  );
  await expect(stat(cache())).rejects.toThrow("ENOENT");
});

test.each([404, 204])("a server that answers %i is named", async (code) => {
  status = code;
  await expect(installTool(cache(), "rust-analyzer", tool())).rejects.toThrow(
    `/rust-analyzer.gz can't be downloaded: Error: it answered ${code}. Check the network.`,
  );
});

test("two installs at once both end with the tool", async () => {
  const install = () => installTool(cache(), "rust-analyzer", tool());
  const path = join(cache(), "rust-analyzer-1", "rust-analyzer");
  expect(await Promise.all([install(), install()])).toEqual([path, path]);
  expect(asked).toBe(2);
  expect(await readdir(cache())).toEqual(["rust-analyzer-1"]);
});

test("a folder without its program is named, to be deleted", async () => {
  const folderOfTool = join(cache(), "rust-analyzer-1");
  await mkdir(folderOfTool, { recursive: true });
  await writeFile(join(folderOfTool, "other"), "");
  await expect(installTool(cache(), "rust-analyzer", tool())).rejects.toThrow(
    /rust-analyzer-1 can't be made: .*ENOTEMPTY.* Delete it if it's there\.$/,
  );
  expect(await readdir(cache())).toEqual(["rust-analyzer-1"]);
});

test("a server that stalls is given up", async () => {
  answer = (response) => response.write(served.subarray(0, 1));
  await expect(
    installTool(cache(), "rust-analyzer", tool(), 300),
  ).rejects.toThrow(
    /\/rust-analyzer\.gz can't be downloaded: TimeoutError: .* due to timeout\. Check the network\.$/,
  );
  await expect(stat(cache())).rejects.toThrow("ENOENT");
});

test("a server that never ends its answer is left early", async () => {
  answer = (response) => {
    const send = () => {
      while (response.write(Buffer.alloc(10_000)));
    };
    response.on("drain", send);
    send();
  };
  await expect(
    installTool(cache(), "rust-analyzer", tool(), 5_000),
  ).rejects.toThrow(`bytes, not the ${served.length} it should have`);
});

test("a server out of reach is named", async () => {
  const build = { url: "http://127.0.0.1:1/ty.gz", bytes: 1, sha256: "" };
  const builds = { [`${process.platform}-${process.arch}`]: build };
  await expect(
    installTool(cache(), "ty", { version: "1", builds }),
  ).rejects.toThrow(
    "http://127.0.0.1:1/ty.gz can't be downloaded: TypeError: fetch failed. Check the network.",
  );
});

test("a cache that can't be written is named", async () => {
  await mkdir(cache(), { mode: 0o500 });
  await expect(installTool(cache(), "rust-analyzer", tool())).rejects.toThrow(
    /^rust-analyzer can't be put in .*: Error: EACCES.*\. Check the free space and that this folder can be written\.$/,
  );
  await rm(cache(), { recursive: true });
  await writeFile(cache(), "");
  await expect(installTool(cache(), "rust-analyzer", tool())).rejects.toThrow(
    /EEXIST.* Check the free space and that this folder can be written\.$/,
  );
});

test("a computer without a build is named with those that have one", async () => {
  const build = { url: "", bytes: 0, sha256: "" };
  await expect(
    installTool(cache(), "ty", {
      version: "1",
      builds: { "linux-x32": build, "haiku-arm": build },
    }),
  ).rejects.toThrow(
    `ty 1 has no build for ${process.platform}-${process.arch}, only for linux-x32 and haiku-arm. Install the app on one of those, or add a build to app/desktop/tools.json.`,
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
});

test("the app's ty is the one whose crates extract uses", async () => {
  const manifest = await readFile(join(app, "../Cargo.toml"), "utf8");
  const comment = manifest.replaceAll("\n# ", " ");
  const [, version] =
    /from the ruff commit ty (\S+) is built from/.exec(comment) ?? [];
  expect(tools.ty?.version).toBe(version);
});

const inCheckout = {
  ty: join(app, `node_modules/.cache/mental/ty-${tools.ty?.version}/ty`),
  mentalc: join(app, "../target/debug/mentalc"),
};
const inPackage = { ty: join(app, "../ty"), mentalc: join(app, "../mentalc") };

function programsWith(resourcesPath: string | undefined) {
  Object.defineProperty(process, "resourcesPath", {
    value: resourcesPath,
    configurable: true,
  });
  onTestFinished(() => void Reflect.deleteProperty(process, "resourcesPath"));
  return { ty: toolPath("ty"), mentalc: toolPath("mentalc") };
}

test("the app finds a checkout's programs in Node and its Electron", () => {
  expect(programsWith(undefined)).toEqual(inCheckout);
  const electron = join(app, "node_modules/electron");
  expect(programsWith(electron)).toEqual(inCheckout);
});

test("the packaged app finds the programs beside it, also by a link", async () => {
  expect(programsWith(join(app, ".."))).toEqual(inPackage);
  const link = join(folder, "Resources");
  await symlink(join(app, ".."), link);
  expect(programsWith(link)).toEqual(inPackage);
});

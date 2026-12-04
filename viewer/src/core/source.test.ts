import { afterEach, expect, test, vi } from "vitest";
import { type DirectoryLike, folderSource, serverSource } from "./source.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const project = {
  revision: "r1",
  dir: "/home/me/shop",
  files: [{ path: ".mental/anchors.jsonl", text: "" }],
};

function answering(body: unknown, status = 200) {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
      }),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

test("the server source loads the project and its revision", async () => {
  const fetch = answering(project);
  const loaded = await serverSource("http://127.0.0.1:9").load(
    new AbortController().signal,
  );
  expect(loaded).toEqual({
    files: project.files,
    dir: "/home/me/shop",
    revision: "r1",
  });
  expect(fetch.mock.calls[0]?.[0]).toBe("http://127.0.0.1:9/api/project");
  answering({ revision: "r2" });
  expect(await serverSource("").revision(new AbortController().signal)).toBe(
    "r2",
  );
});

test("an answer the viewer cannot read says to rebuild", async () => {
  for (const body of [
    { ...project, files: [{ path: 1 }] },
    { ...project, dir: 3 },
    null,
    [1],
  ]) {
    answering(body);
    await expect(
      serverSource("").load(new AbortController().signal),
    ).rejects.toThrow(
      "mentaldbg serve sent a project the viewer cannot read; rebuild both with `mise run viewer`",
    );
  }
  answering({ revision: 5 });
  await expect(
    serverSource("").revision(new AbortController().signal),
  ).rejects.toThrow("sent a revision");
  answering(7);
  await expect(
    serverSource("").revision(new AbortController().signal),
  ).rejects.toThrow("sent a revision");
});

test("a refusal passes on what the server said", async () => {
  answering("cannot read `.mental/model/pin.jsonl` as text", 500);
  await expect(
    serverSource("").load(new AbortController().signal),
  ).rejects.toThrow("cannot read `.mental/model/pin.jsonl` as text");
});

test("a server that cannot be reached says how to start it", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))),
  );
  await expect(
    serverSource("").load(new AbortController().signal),
  ).rejects.toThrow(
    "cannot reach mentaldbg serve (TypeError: Failed to fetch); start it with `mentaldbg serve`",
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Promise.reject("down")),
  );
  await expect(
    serverSource("").load(new AbortController().signal),
  ).rejects.toThrow("cannot reach mentaldbg serve (down)");
});

test("server_source_times_out", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    ),
  );
  const loading = serverSource("").load(new AbortController().signal);
  const caught = loading.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(5000);
  expect(String(await caught)).toBe(
    "Error: mentaldbg serve did not answer within 5 s; check that it still runs, or start it again with `mentaldbg serve`",
  );
});

test("a load stopped by its caller is not a timeout", async () => {
  const stop = new AbortController();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("stopped", "AbortError")),
          ),
        ),
    ),
  );
  const loading = serverSource("").load(stop.signal);
  stop.abort();
  await expect(loading).rejects.toThrow("stopped");
});

/** A folder as the browser hands it over, from a map of paths to texts. */
function folder(
  files: Record<string, string>,
  unreadable: string[] = [],
): DirectoryLike {
  const file = (path: string) => ({
    isFile: true,
    file: (
      done: (file: { text(): Promise<string> }) => void,
      failed: (error: unknown) => void,
    ) =>
      unreadable.includes(path)
        ? failed(new Error("unreadable"))
        : done({ text: async () => files[path] ?? "" }),
  });
  return {
    getFile: (path, _options, found, missing) => {
      if (path === "a-folder")
        return found?.({
          isFile: false,
          isDirectory: true,
        } as unknown as FileSystemEntry);
      if (path != null && path in files)
        return found?.(file(path) as unknown as FileSystemEntry);
      missing?.(new DOMException("missing"));
    },
    getDirectory: (path, _options, found, missing) => {
      const prefix = `${path}/`;
      const names = Object.keys(files).filter((each) =>
        each.startsWith(prefix),
      );
      if (path === ".mental/model" && names.length > 0) {
        return found?.({
          isDirectory: true,
          createReader: () => ({
            readEntries: (done: (entries: unknown[]) => void) =>
              done([
                ...names.map((each) => ({
                  name: each.slice(prefix.length),
                  isFile: true,
                })),
                { name: "nested", isFile: false },
              ]),
          }),
        } as unknown as FileSystemEntry);
      }
      if (path === ".mental/model")
        return missing?.(new DOMException("missing"));
      return found?.({ isDirectory: false } as unknown as FileSystemEntry);
    },
  };
}

const anchors = [
  '{"id":"s/unit:s","path":"pyproject.toml","lines":[1,1],"quote":"q"}',
  '{"id":"s/unit:s/pin:a","path":"../outside.txt","lines":[1,1],"quote":"q"}',
  '{"id":"s/unit:s/pin:b","path":"/etc/passwd","lines":[1,1],"quote":"q"}',
  '{"id":"s/unit:s/pin:c","path":"src/./app.py","lines":[1,1],"quote":"q"}',
  '{"id":"s/unit:s/pin:d","path":"src/app.py","lines":[1,1],"quote":"q"}',
  '{"id":"s/unit:s/pin:e","path":"src/app.py","lines":[2,2],"quote":"q"}',
  '{"id":"s/unit:s/pin:f","path":"a-folder","lines":[2,2],"quote":"q"}',
  '{"id":"s/unit:s/pin:g","path":"gone.py","lines":[2,2],"quote":"q"}',
  '{"id":"s/unit:s/pin:h","path":"locked.py","lines":[2,2],"quote":"q"}',
  '{"no":"path"}',
  "not json",
  "",
].join("\n");

test("folder_source_reads_entries", async () => {
  const source = folderSource(
    folder(
      {
        ".mental/model/build_unit.jsonl": "units",
        ".mental/model/format.json": "format",
        ".mental/anchors.jsonl": anchors,
        "pyproject.toml": "toml",
        "src/app.py": "app",
        "locked.py": "x",
        "../outside.txt": "outside",
      },
      ["locked.py"],
    ),
  );
  const loaded = await source.load(new AbortController().signal);
  expect(loaded.files.map((file) => file.path)).toEqual([
    ".mental/model/build_unit.jsonl",
    ".mental/model/format.json",
    ".mental/anchors.jsonl",
    "pyproject.toml",
    "src/app.py",
  ]);
  expect(loaded.files.at(-1)?.text).toBe("app");
  expect([loaded.dir, loaded.revision]).toEqual([null, null]);
  expect(await source.revision(new AbortController().signal)).toBeNull();
});

test("a folder file whose text cannot be read is left out", async () => {
  const broken = folder({
    ".mental/model/format.json": "format",
    ".mental/anchors.jsonl": "",
  });
  const reading: DirectoryLike = {
    ...broken,
    getFile: (path, options, found, missing) =>
      broken.getFile(
        path,
        options,
        (entry) =>
          found?.({
            ...entry,
            isFile: true,
            file: (done: (file: { text(): Promise<string> }) => void) =>
              done({ text: () => Promise.reject(new Error("io")) }),
          } as unknown as FileSystemEntry),
        missing,
      ),
  };
  expect(
    (await folderSource(reading).load(new AbortController().signal)).files,
  ).toEqual([]);
});

test("folder_without_model_names_mentalc_build", async () => {
  await expect(
    folderSource(folder({ "pyproject.toml": "x" })).load(
      new AbortController().signal,
    ),
  ).rejects.toThrow(
    "the folder has no `.mental/model/`; run `mentalc build` in it first, then drop it again",
  );
  const notAFolder: DirectoryLike = {
    ...folder({}),
    getDirectory: (_path, _options, found) =>
      found?.({ isDirectory: false } as unknown as FileSystemEntry),
  };
  await expect(
    folderSource(notAFolder).load(new AbortController().signal),
  ).rejects.toThrow("has no `.mental/model/`");
});

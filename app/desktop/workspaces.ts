import { randomUUID } from "node:crypto";
import {
  access,
  constants,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";
import type {
  HostError,
  Reply,
  Repository,
  Result,
  Workspace,
} from "../host/contract.ts";
import { errorCode, Failure, folderFailure } from "./failure.ts";
import { writeAtomically } from "./files/atomic.ts";
import { jsonFile } from "./files/json.ts";
import { LastWorkspace } from "./last-workspace.ts";

const storedFolder = z.strictObject({
  id: z.uuid(),
  path: z.string().refine(isAbsolute, "Expected an absolute path"),
  trusted: z.boolean(),
});

const storedWorkspace = z.strictObject({
  format: z.literal(1),
  id: z.uuid(),
  name: z.string(),
  folders: z.array(storedFolder),
});

type StoredFolder = z.infer<typeof storedFolder>;
type StoredWorkspace = z.infer<typeof storedWorkspace>;

/** Workspaces and their linked folders, one file each in the data folder. */
export class WorkspaceStore {
  readonly #folder: string;
  readonly #label: string;
  readonly #last: LastWorkspace;
  #open: string | null = null;
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(dataFolder: string) {
    this.#folder = join(dataFolder, "workspaces");
    this.#label = `The workspaces folder ${this.#folder}`;
    this.#last = new LastWorkspace(dataFolder);
  }

  async list(): Promise<Result<"workspace.list">> {
    const { stored, problems } = await this.#readAll();
    const last = await this.#last.read();
    if (!last.ok) problems.push(last.error);
    const open = stored.find(({ id }) => this.isOpen(id));
    stored.sort((one, other) => one.name.localeCompare(other.name, "en"));
    return {
      found: await Promise.all(stored.map(describeWorkspace)),
      open: open?.id ?? null,
      problems,
    };
  }

  create(name: string): Promise<Workspace> {
    return this.#afterLastChange(async () => {
      await this.#openFolder();
      const workspace: StoredWorkspace = {
        format: 1,
        id: randomUUID(),
        name,
        folders: [],
      };
      await this.#write(workspace);
      return describeWorkspace(workspace);
    });
  }

  rename(workspace: string, name: string): Promise<Workspace> {
    return this.#afterLastChange(async () => {
      const renamed = { ...(await this.#stored(workspace)), name };
      await this.#write(renamed);
      return describeWorkspace(renamed);
    });
  }

  /** Forgets a workspace, and gives the IDs of what was linked in it. */
  remove(workspace: string): Promise<string[]> {
    return this.#afterLastChange(async () => {
      const { folders } = await this.#stored(workspace);
      await rm(this.#path(workspace)).catch((error: unknown) => {
        throw folderFailure(this.#label, "written", error);
      });
      return folders.map(({ id }) => id);
    });
  }

  /** Opens the workspace, and notes it for the next start of the app. */
  open(workspace: string): Promise<void> {
    return this.#afterLastChange(async () => {
      await this.#stored(workspace);
      await this.#last.write(workspace);
      this.#open = workspace;
    });
  }

  /** Opens the workspace noted last, and says whether that was possible. */
  async openLast(): Promise<boolean> {
    const last = await this.#last.read();
    if (!last.ok || last.value === null) return false;
    if (!(await this.#read(last.value)).ok) return false;
    this.#open = last.value;
    return true;
  }

  isOpen(workspace: string): boolean {
    return workspace === this.#open;
  }

  link(workspace: string, folder: string): Promise<Repository> {
    return this.#afterLastChange(async () => {
      const stored = await this.#stored(workspace);
      const { folders } = stored;
      const path = await canonicalFolder(folder);
      refuseLinked(path, folders);
      const linked = { id: randomUUID(), path, trusted: false };
      await this.#write({ ...stored, folders: [...folders, linked] });
      return describeFolder(linked);
    });
  }

  unlink(repository: string): Promise<void> {
    return this.#afterLastChange(async () => {
      const { workspace, others } = await this.#holding(repository);
      await this.#write({ ...workspace, folders: others });
    });
  }

  locate(repository: string, folder: string): Promise<Repository> {
    return this.#change(repository, async (others) => {
      const path = await canonicalFolder(folder);
      refuseLinked(path, others);
      return { path, trusted: false };
    });
  }

  trust(repository: string): Promise<Repository> {
    return this.#change(repository, async () => ({ trusted: true }));
  }

  /**
   * Calls `use` with a linked repository whose folder is there, before any later
   * change: what it starts for the repository is there for an unlink to stop.
   */
  withRepository<T>(
    repository: string,
    use: (repository: Repository) => T,
  ): Promise<T> {
    return this.#afterLastChange(async () => {
      const { linked } = await this.#holding(repository);
      const found = await describeFolder(linked);
      if (found.state === "missing") {
        throw new Failure({
          category: "not-found",
          message: `The folder ${found.path} is gone. Put it back, or choose Locate or Unlink in Manage Workspaces.`,
        });
      }
      return use(found);
    });
  }

  #change(
    repository: string,
    change: (others: StoredFolder[]) => Promise<Partial<StoredFolder>>,
  ): Promise<Repository> {
    return this.#afterLastChange(async () => {
      const { workspace, linked, others } = await this.#holding(repository);
      const changed = { ...linked, ...(await change(others)) };
      const folders = workspace.folders.map((each) =>
        each === linked ? changed : each,
      );
      await this.#write({ ...workspace, folders });
      return describeFolder(changed);
    });
  }

  #afterLastChange<T>(change: () => Promise<T>): Promise<T> {
    const result = this.#lastChange.then(change);
    this.#lastChange = Promise.allSettled([result]);
    return result;
  }

  async #stored(workspace: string): Promise<StoredWorkspace> {
    await this.#openFolder();
    const read = await this.#read(workspace);
    if (!read.ok) throw new Failure(read.error);
    return read.value;
  }

  async #holding(repository: string) {
    const { stored, problems } = await this.#readAll();
    for (const workspace of stored) {
      const linked = workspace.folders.find(({ id }) => id === repository);
      if (linked !== undefined) {
        const others = workspace.folders.filter((each) => each !== linked);
        return { workspace, linked, others };
      }
    }
    const reasons =
      problems.length === 0
        ? ["It may have been unlinked: reload the workspace."]
        : problems.map(({ message }) => message);
    throw new Failure({
      category: "not-found",
      message: `No workspace that can be read links a repository with the ID ${repository}. ${reasons.join("\n")}`,
    });
  }

  async #readAll() {
    const stored: StoredWorkspace[] = [];
    const problems: HostError[] = [];
    for (const id of await this.#ids()) {
      const read = await this.#read(id);
      if (read.ok) stored.push(read.value);
      else problems.push(read.error);
    }
    return { stored, problems };
  }

  async #openFolder(): Promise<string[]> {
    try {
      const names = await readdir(this.#folder);
      await access(this.#folder, constants.X_OK);
      return names;
    } catch (error) {
      if (errorCode(error) === "ENOENT") return [];
      throw folderFailure(this.#label, "read", error);
    }
  }

  async #ids(): Promise<string[]> {
    const names = await this.#openFolder();
    return names
      .filter((name) => name.endsWith(".json"))
      .map((name) => basename(name, ".json"))
      .sort();
  }

  async #read(id: string): Promise<Reply<StoredWorkspace>> {
    const path = this.#path(id);
    let bytes: Uint8Array;
    try {
      bytes = await readFile(path);
    } catch (error) {
      return {
        ok: false,
        error:
          errorCode(error) === "ENOENT"
            ? {
                category: "not-found",
                message: `No workspace has the ID ${id}: ${path} is gone. Create the workspace again.`,
              }
            : {
                category: "unavailable",
                message: `The workspace file ${path} can't be opened: ${error}. Make it a file you can read.`,
              },
      };
    }
    const parsed = workspaceFile(id).safeParse(bytes);
    return parsed.success
      ? { ok: true, value: parsed.data }
      : {
          ok: false,
          error: {
            category: "validation",
            message: `The workspace file ${path} can't be read, and the app leaves it as it is:\n${z.prettifyError(parsed.error)}\nCorrect the file, or move it out of the folder.`,
          },
        };
  }

  async #write(workspace: StoredWorkspace): Promise<void> {
    const text = `${JSON.stringify(workspace, null, 2)}\n`;
    try {
      await writeAtomically(this.#path(workspace.id), text);
    } catch (error) {
      throw folderFailure(this.#label, "written", error);
    }
  }

  #path(id: string): string {
    return join(this.#folder, `${id}.json`);
  }
}

function workspaceFile(id: string) {
  return jsonFile.pipe(
    storedWorkspace.refine((workspace) => workspace.id === id, {
      message: "Expected the ID the file is named after",
      path: ["id"],
    }),
  );
}

async function canonicalFolder(folder: string): Promise<string> {
  const path = await realpath(folder).catch((error: unknown) => {
    throw new Failure({
      category: "not-found",
      message: `The folder ${folder} can't be opened: ${error}. Pick a folder that exists.`,
    });
  });
  if (!(await stat(path)).isDirectory()) {
    throw new Failure({
      category: "validation",
      message: `${folder} isn't a folder. Pick the repository's own folder.`,
    });
  }
  return path;
}

function refuseLinked(path: string, folders: StoredFolder[]): void {
  if (folders.some((each) => each.path === path)) {
    throw new Failure({
      category: "validation",
      message: `${path} is already linked in this workspace. Pick another folder.`,
    });
  }
}

async function describeWorkspace({
  id,
  name,
  folders,
}: StoredWorkspace): Promise<Workspace> {
  const repositories = await Promise.all(folders.map(describeFolder));
  return { id, name, repositories };
}

async function describeFolder({
  id,
  path,
  trusted,
}: StoredFolder): Promise<Repository> {
  const present = await isFolderAtItsCanonicalPath(path);
  return {
    id,
    name: basename(path),
    path,
    languages: present ? await languagesOf(path) : [],
    state: present ? "present" : "missing",
    trusted,
  };
}

function isFolderAtItsCanonicalPath(path: string): Promise<boolean> {
  return Promise.all([realpath(path), stat(path)]).then(
    ([canonical, found]) => canonical === path && found.isDirectory(),
    () => false,
  );
}

async function languagesOf(path: string): Promise<Repository["languages"]> {
  const languages: Repository["languages"] = [];
  if (await isFile(join(path, "pyproject.toml"))) languages.push("python");
  if (await isFile(join(path, "Cargo.toml"))) languages.push("rust");
  return languages;
}

function isFile(path: string): Promise<boolean> {
  return stat(path).then(
    (found) => found.isFile(),
    () => false,
  );
}

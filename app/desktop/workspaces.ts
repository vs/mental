import { randomUUID } from "node:crypto";
import { access, constants, readdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type {
  HostError,
  Reply,
  Repository,
  Result,
  Workspace,
} from "../host/contract.ts";
import { isInside } from "./access.ts";
import { errorCode, Failure, folderFailure } from "./failure.ts";
import { absolutePath } from "./files/absolute-path.ts";
import { writeAtomically } from "./files/atomic.ts";
import { jsonFile } from "./files/json.ts";
import { Folders } from "./folders.ts";
import { lastWorkspaceFile } from "./last-workspace.ts";
import { requireTrust, type WorkspaceRepository } from "./trust.ts";

const storedFolder = z.strictObject({
  id: z.uuid(),
  path: absolutePath,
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

/** No workspace holds the repository. Each problem has lines of its own. */
export class NoRepository extends Failure {}

/** Workspaces and their added folders, one file each in the data folder. */
export class WorkspaceStore {
  readonly dataFolder: string;
  readonly #folder: string;
  readonly #label: string;
  readonly #last: ReturnType<typeof lastWorkspaceFile>;
  readonly #folders: Folders;
  #open: string | null = null;
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(dataFolder: string, folderLimitMs = 5_000) {
    this.dataFolder = dataFolder;
    this.#folder = join(dataFolder, "workspaces");
    this.#label = `The workspaces folder ${this.#folder}`;
    this.#last = lastWorkspaceFile(dataFolder);
    this.#folders = new Folders(folderLimitMs);
  }

  async list(): Promise<Result<"workspace.list">> {
    const { stored, problems } = await this.#readAll();
    const last = await this.#last.read();
    if (!last.ok) problems.push(last.error);
    const open = stored.find(({ id }) => this.isOpen(id));
    stored.sort((one, other) => one.name.localeCompare(other.name, "en"));
    const described = await Promise.all(
      stored.map((workspace) => this.#describe(workspace)),
    );
    return {
      found: described.map(({ workspace }) => workspace),
      open: open?.id ?? null,
      problems: [...problems, ...described.flatMap((each) => each.problems)],
    };
  }

  /**
   * A folder that doesn't answer is missing; `list` says why. A repository that
   * was removed or located while the folders were asked is left out.
   */
  async repositoriesOf(workspace: string): Promise<WorkspaceRepository[]> {
    const stored = await this.#afterLastChange(() => this.#stored(workspace));
    const { repositories } = (await this.#describe(stored)).workspace;
    const { folders } = await this.#afterLastChange(() =>
      this.#stored(workspace),
    );
    return repositories.flatMap((found) => {
      const isStill = ({ id, path }: StoredFolder) =>
        id === found.id && path === found.path;
      const held = folders.find(isStill);
      return held ? [this.#withTrust(found, held)] : [];
    });
  }

  /** What `repositoriesOf` gives for the workspace that holds this one. */
  async repositoriesAround(repository: string): Promise<WorkspaceRepository[]> {
    const { workspace } = await this.#afterLastChange(() =>
      this.#holding(repository),
    );
    return this.repositoriesOf(workspace.id);
  }

  async create(name: string): Promise<Workspace> {
    const id = randomUUID();
    await this.#afterLastChange(async () => {
      const { stored } = await this.#readAll();
      refuseTaken(name, stored);
      await this.#write({ format: 1, id, name, folders: [] });
    });
    return { id, name, repositories: [] };
  }

  async rename(workspace: string, name: string): Promise<Workspace> {
    const renamed = await this.#afterLastChange(async () => {
      const changed = { ...(await this.#stored(workspace)), name };
      const { stored } = await this.#readAll();
      refuseTaken(
        name,
        stored.filter(({ id }) => id !== workspace),
      );
      await this.#write(changed);
      return changed;
    });
    return (await this.#describe(renamed)).workspace;
  }

  /** Forgets a workspace, and gives the IDs of the repositories it held. */
  remove(workspace: string): Promise<string[]> {
    return this.#afterLastChange(async () => {
      const { folders } = await this.#stored(workspace);
      await rm(this.#path(workspace)).catch((error: unknown) => {
        throw folderFailure(this.#label, "written", error);
      });
      return folders.map(({ id }) => id);
    });
  }

  /**
   * Calls `use` between two changes, if the workspace is still there: what it
   * starts for the workspace is there for its removal to end.
   */
  withWorkspace<T>(workspace: string, use: () => T): Promise<T> {
    return this.#afterLastChange(async () => {
      await this.#stored(workspace);
      return use();
    });
  }

  /** Opens the workspace, and notes it for the next start of the app. */
  open(workspace: string): Promise<void> {
    return this.#afterLastChange(async () => {
      await this.#stored(workspace);
      await this.#last.write({ format: 1, workspace });
      this.#open = workspace;
    });
  }

  /** Opens the workspace noted last, and says whether that was possible. */
  async openLast(): Promise<boolean> {
    const last = await this.#last.read();
    if (!last.ok || last.value === null) return false;
    const { workspace } = last.value;
    if (!(await this.#read(workspace)).ok) return false;
    this.#open = workspace;
    return true;
  }

  isOpen(workspace: string): boolean {
    return workspace === this.#open;
  }

  async add(workspace: string, folder: string): Promise<Repository> {
    await this.#afterLastChange(() => this.#stored(workspace));
    const path = await this.#folders.canonical(folder);
    return this.#addFolder(path, async () => {
      const stored = await this.#stored(workspace);
      refuseAdded(path, stored.folders);
      return stored;
    });
  }

  /**
   * Adds the folder that the user was shown, and no other one, beside the
   * repository that uses it.
   */
  async addShown(repository: string, path: string): Promise<Repository> {
    const canonical = await this.#folders.canonical(path);
    if (canonical !== path) {
      throw new Failure({
        category: "validation",
        message: `${path} leads to ${canonical} now, so the app adds nothing. List the libraries again to see where the library comes from.`,
      });
    }
    const before = await this.#afterLastChange(() => this.#holding(repository));
    const compared = before.workspace.folders.map((each) => each.path);
    const around = await this.#folders.around(path, compared);
    return this.#addFolder(path, async () => {
      const { workspace } = await this.#holding(repository);
      refuseInside(path, workspace.folders, around);
      requireCompared(workspace.folders, compared);
      return workspace;
    });
  }

  async #addFolder(
    path: string,
    readWorkspace: () => Promise<StoredWorkspace>,
  ): Promise<Repository> {
    const added = { id: randomUUID(), path, trusted: false };
    await this.#afterLastChange(async () => {
      const stored = await readWorkspace();
      await this.#write({ ...stored, folders: [...stored.folders, added] });
    });
    return (await this.#folders.describeAnyway(added)).repository;
  }

  drop(repository: string): Promise<void> {
    return this.#afterLastChange(async () => {
      const { workspace, others } = await this.#holding(repository);
      await this.#write({ ...workspace, folders: others });
    });
  }

  /**
   * Waits for `onStored`, which gets the new folder and the one before it, once
   * the new one counts and before it is described.
   */
  async locate(
    repository: string,
    folder: string,
    onStored: (path: string, before: string) => Promise<void> = async () => {},
  ): Promise<Repository> {
    await this.#afterLastChange(() => this.#holding(repository));
    const path = await this.#folders.canonical(folder);
    let before = path;
    const located = await this.#change(repository, (held, others) => {
      refuseAdded(path, others);
      before = held.path;
      return { path, trusted: false };
    });
    await onStored(path, before);
    return (await this.#folders.describeAnyway(located)).repository;
  }

  /** `path` is the folder that the user was shown. */
  async trust(repository: string, path: string): Promise<Repository> {
    const trusted = await this.#change(repository, (held) => {
      requireFolder(held, path);
      return { trusted: true };
    });
    return (await this.#folders.describeAnyway(trusted)).repository;
  }

  /**
   * Calls `use` with an added repository whose folder is there, between two
   * changes: what it starts for the repository is there for its removal to stop.
   */
  async withRepository<T>(
    repository: string,
    use: (repository: WorkspaceRepository) => T,
  ): Promise<T> {
    const { held } = await this.#afterLastChange(() =>
      this.#holding(repository),
    );
    const found = await this.#folders.describe(held);
    requirePresent(found);
    return this.#afterLastChange(async () => {
      const { held } = await this.#holding(repository);
      requireFolder(held, found.path);
      return use(this.#withTrust(found, held));
    });
  }

  /** Trust is what is stored now, whatever it was before `found` was read. */
  #withTrust(
    found: Repository,
    { trusted }: StoredFolder,
  ): WorkspaceRepository {
    const whileTrusted = <T extends object>(start: () => T) =>
      this.#afterLastChange(async () => {
        const { held } = await this.#holding(found.id);
        requireFolder(held, found.path);
        requireTrust(held);
        return start();
      });
    return { ...found, trusted, whileTrusted };
  }

  async #describe({ id, name, folders }: StoredWorkspace) {
    const described = await Promise.all(
      folders.map((folder) => this.#folders.describeAnyway(folder)),
    );
    const repositories = described.map(({ repository }) => repository);
    return {
      workspace: { id, name, repositories },
      problems: described.flatMap(({ problems }) => problems),
    };
  }

  #change(
    repository: string,
    change: (
      held: StoredFolder,
      others: StoredFolder[],
    ) => Partial<StoredFolder>,
  ): Promise<StoredFolder> {
    return this.#afterLastChange(async () => {
      const { workspace, held, others } = await this.#holding(repository);
      const result = { ...held, ...change(held, others) };
      const folders = workspace.folders.map((each) =>
        each === held ? result : each,
      );
      await this.#write({ ...workspace, folders });
      return result;
    });
  }

  /** Runs one change of the app's own files at a time, and no added folder's. */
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
      const held = workspace.folders.find(({ id }) => id === repository);
      if (held !== undefined) {
        const others = workspace.folders.filter((each) => each !== held);
        return { workspace, held, others };
      }
    }
    const reasons =
      problems.length === 0
        ? [
            "It may have been removed from its workspace; its files stay where they are. Reload the workspace.",
          ]
        : problems.map(({ message }) => message);
    throw new NoRepository({
      category: "not-found",
      message: `No workspace that can be read has a repository with the ID ${repository}. ${reasons.join("\n")}`,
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

/** What was said or read of one folder doesn't hold for another. */
function requireFolder(held: StoredFolder, path: string): void {
  if (held.path === path) return;
  throw new Failure({
    category: "not-found",
    message: `The repository was located at ${held.path} meanwhile, so nothing was done for ${path}. Check that this is the folder you mean, then try again.`,
  });
}

function refuseAdded(path: string, folders: StoredFolder[]): void {
  if (folders.some((each) => each.path === path)) {
    throw new Failure({
      category: "validation",
      message: `${path} was already added to this workspace. Pick another folder.`,
    });
  }
}

/** `around` are the folders that hold it by another path. */
function refuseInside(
  path: string,
  folders: StoredFolder[],
  around: string[],
): void {
  const holding = folders.find(
    (each) => isInside(each.path, path) || around.includes(each.path),
  );
  if (holding === undefined) return;
  throw new Failure({
    category: "validation",
    message: `${path} is in the workspace already, in ${holding.path}. Open it from there.`,
  });
}

function requireCompared(folders: StoredFolder[], compared: string[]): void {
  if (folders.every(({ path }) => compared.includes(path))) return;
  throw new Failure({
    category: "unavailable",
    message:
      "The workspace changed meanwhile, so the app adds nothing. Try again.",
  });
}

/** The name of a file that can't be read isn't known, so it stops nothing. */
function refuseTaken(name: string, others: StoredWorkspace[]): void {
  const taken = others.find(
    (each) => comparable(each.name) === comparable(name),
  );
  if (taken === undefined) return;
  throw new Failure({
    category: "validation",
    message: `The name "${taken.name}" is taken by another workspace. Type another name.`,
  });
}

const comparable = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFC");

export function requirePresent({
  path,
  state,
}: Pick<Repository, "path" | "state">): void {
  if (state === "present") return;
  throw new Failure({
    category: "not-found",
    message: `The folder ${path} can't be found. Put it back if it was moved, or, in Manage Workspaces, locate it or remove it from the workspace.`,
  });
}

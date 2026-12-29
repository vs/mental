import { z } from "zod";
import { webAddress } from "./web-address.ts";

const hostError = z.strictObject({
  category: z.enum([
    "validation",
    "not-found",
    "unavailable",
    "check-failed",
    "internal",
  ]),
  message: z.string(),
});

const language = z.enum(["python", "rust"]);

const repository = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  path: z.string(),
  /** With the home folder as `~`, which the page isn't told. */
  shownPath: z.string(),
  languages: z.array(language),
  state: z.enum(["present", "missing"]),
  /** Only in a trusted repository does the app run Cargo or rust-analyzer. */
  trusted: z.boolean(),
});

const workspace = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  repositories: z.array(repository),
});

/** So that no message is much larger than the text of a file. */
export const MOST_USAGES_AT_ONCE = 500;

/** What a workspace keeps between starts: of more, the oldest are left out. */
export const MOST_SAVED_TABS = 200;
export const MOST_SAVED_PLACES = 200;
/** In one tree. */
export const MOST_SAVED_FOLDERS = 5_000;

/** The best results of a search by name: a query with more needs more letters. */
export const MOST_NAMES = 100;

const workspaceName = z
  .string()
  .trim()
  .min(1, "Type a name for the workspace.");

const fileContent = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("text"),
    text: z.string(),
    /** Whether the text is small enough to be colored. */
    highlight: z.boolean(),
  }),
  z.strictObject({ kind: z.literal("too-large"), bytes: z.int() }),
  z.strictObject({ kind: z.literal("not-text") }),
  z.strictObject({ kind: z.literal("deleted") }),
]);

/** Whole and as a browser takes it, for a browser must not read it otherwise. */
const browserAddress = z.string().superRefine((given, context) => {
  const parsed = webAddress(given);
  if ("why" in parsed) context.addIssue(parsed.why);
  else if (parsed.address !== given) {
    context.addIssue(`A browser would take this as ${parsed.address}.`);
  }
});

const image = z.strictObject({
  type: z.enum([
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/svg+xml",
  ]),
  bytes: z.instanceof(Uint8Array<ArrayBuffer>),
});

const library = z.strictObject({
  name: z.string(),
  version: z.string(),
  /** Whether the repository itself asks for it, and not only a library does. */
  direct: z.boolean(),
  /** Whether it's the language's standard library. */
  standard: z.boolean(),
  /** The folder its files are in, which other libraries can share. */
  root: z.string(),
  /** Paths relative to `root`, sorted. A file on the list can be gone. */
  files: z.array(z.string()),
  /** The folder it was installed from, if that is on this computer. */
  localPath: z.string().nullable(),
});

const libraries = z.strictObject({
  found: z.array(library),
  /** One stands for all libraries of a language that can't be read. */
  problems: z.array(
    z.strictObject({
      message: z.string(),
      /** What to run in a terminal to solve it. */
      command: z.string().nullable(),
      /** Whether `workspace.trust` solves it. */
      asksTrust: z.boolean(),
      /** What Cargo said, when it is what failed: short, plain text. */
      cargoMessage: z.string().nullable(),
    }),
  ),
});

/** A dependency of one repository on another in the same workspace. */
const link = z.strictObject({
  /** The ID of the repository that depends on the other. */
  from: z.uuid(),
  to: z.uuid(),
});

const links = z.strictObject({
  found: z.array(link),
  /** Those of the repositories with links that can't be found. */
  problems: z.array(
    z.strictObject({
      repository: z.uuid(),
      message: z.string(),
      /** What to run in a terminal to solve it. */
      command: z.string().nullable(),
    }),
  ),
});

/** The language server of a repository. */
const server = z.strictObject({ repository: z.uuid(), language });

const serverState = z.enum(["stopped", "loading", "ready", "failed"]);

const serverStatus = z.strictObject({
  ...server.shape,
  state: serverState,
  /** Why it failed, or what it lacks although it is `ready`. */
  problem: z
    .strictObject({
      message: z.string(),
      /** What to run in a terminal to solve it. */
      command: z.string().nullable(),
      /** Whether `servers.pick` can solve it. */
      asksProgram: z.boolean(),
      /** The last words of a program that failed: short, plain text. */
      said: z.strictObject({ by: z.string(), text: z.string() }).nullable(),
    })
    .nullable(),
});

/**
 * Relative to a repository, or absolute for a file of one of its libraries. As
 * `nameFrom` gives it: a lone surrogate stands for a byte that isn't UTF-8.
 */
export const filePath = z
  .string()
  .refine((path) => !path.includes("\0"), "Expected no zero character")
  .refine(
    (path) => !/[\ud800-\udc7f\udd00-\udfff]/u.test(path),
    "Expected no lone surrogate but those that stand for a byte",
  );

const place = z.strictObject({
  /** For a library's file, the repository it was opened from. */
  repository: z.uuid(),
  path: filePath,
  /** Counted from 0. CR, LF and CRLF each end a line. */
  line: z.int().min(0),
  /** Counted from 0, in UTF-16 code units. */
  column: z.int().min(0),
});

const openFile = place.pick({ repository: true, path: true });

/** Where the cursor was in a file, and how the view showed it. */
const savedPlace = place.extend({
  /** Where the selection starts that ends at the cursor, if there is one. */
  anchor: place.pick({ line: true, column: true }).optional(),
  /** In pixels. Without it, the view puts the line in its middle. */
  scrollTop: z.number().min(0).optional(),
  /** How the tab shows the file. A file from before there was a choice has none. */
  view: z.enum(["page", "source"]).optional(),
  /** The line at the top of the view, from 0, and how far within it. */
  topLine: z.number().min(0).optional(),
  /** For a place found through an installed copy, the declaration there. */
  installedCopy: place.optional(),
});

const savedTab = savedPlace.extend({ lasting: z.boolean() });

/** The files or the libraries of a repository in the sidebar. */
const savedTree = z.strictObject({
  open: z.boolean(),
  /** The open folders in it. */
  folders: z.array(filePath.min(1)).max(MOST_SAVED_FOLDERS),
});

const savedSidebar = z.strictObject({
  shown: z.boolean(),
  /** In pixels. */
  scrollTop: z.number().min(0),
  /** By their IDs, those with anything open. */
  repositories: z.record(
    z.uuid(),
    z.strictObject({ files: savedTree, libraries: savedTree }),
  ),
});

/** How a workspace is left and found again. It holds no text of a file. */
export const viewState = z
  .strictObject({
    format: z.literal(1),
    tabs: z
      .array(savedTab)
      .max(MOST_SAVED_TABS)
      .refine(
        (tabs) =>
          new Set(tabs.map(({ repository, path }) => `${repository}:${path}`))
            .size === tabs.length,
        "Expected each file in one tab",
      ),
    /** The index of the open tab. */
    active: z.int().min(0).nullable(),
    history: z
      .strictObject({
        places: z.array(savedPlace).max(MOST_SAVED_PLACES),
        /** Which of them the user is at; -1 before the first. */
        at: z.int().min(-1),
      })
      .refine(({ places, at }) => at < places.length, "Expected a place there"),
    sidebar: savedSidebar.default({
      shown: true,
      scrollTop: 0,
      repositories: {},
    }),
    /** Whether the keyboard focus was in the open file's text. */
    sourceHasFocus: z.boolean().default(false),
  })
  .refine(({ tabs, active }) => (active ?? -1) < tabs.length, {
    message: "Expected a tab there",
    path: ["active"],
  });

/** The page's name for one search. */
const search = z.uuid();

const usage = z.strictObject({
  place,
  /** Without its indent, and only what is around the name if it is long. */
  line: z.string(),
  /** Where the name is in `line`, in UTF-16 code units. */
  name: z.strictObject({ from: z.int().min(0), to: z.int().min(0) }),
  /**
   * Whether the server was asked about the declaration itself, about it in a
   * copy installed from its repository, or about its name in another version of
   * its library.
   */
  match: z.enum(["exact", "copy", "name"]),
});

const whyNot = {
  message: z.string(),
  /** What to run in a terminal to solve it. */
  command: z.string().nullable(),
};

const found = z.strictObject({
  place,
  /**
   * The declaration in a copy installed from an added repository, if that is
   * where it was found. `place` is then the same module and qualified name in
   * the repository.
   */
  installedCopy: place.nullable(),
  /**
   * Why the installed copy opens and not the repository that it is from. The
   * first of several also says why another declaration can't be opened.
   */
  problem: z.string().nullable(),
});

/** A file, at its start, or a symbol, where its name is declared. */
const namedPlace = z.strictObject({
  place,
  symbol: z
    .strictObject({
      name: z.string(),
      /** One word for it: `class`, `function` or `method`, for example. */
      kind: z.string(),
      /** What it is declared in, as a method in its class. */
      container: z.string().nullable(),
    })
    .nullable(),
});

const buildProblem = z.strictObject({
  /** The kind of problem, as `move-race`. */
  code: z.string(),
  message: z.string(),
  /** In the repository. `null` if `mentalc` names no place that can be opened. */
  place: place.omit({ repository: true }).nullable(),
});

const buildEnd = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("finished"),
    /** 1 when some of the problems are errors in the project. */
    code: z.union([z.literal(0), z.literal(1)]),
    /** In the order of `mentalc`. */
    problems: z.array(buildProblem),
    /** Whether there are records to run. */
    hasModel: z.boolean(),
    /** Why the places of some problems aren't known, if that went wrong. */
    whyUnplaced: z.string().nullable(),
  }),
  z.strictObject({ kind: z.literal("failed"), ...whyNot }),
  z.strictObject({ kind: z.literal("canceled") }),
]);

/** The newest build of a folder since the app started. */
const build = z.strictObject({
  /** The repository's folder, which can be added to more than one workspace. */
  path: z.string(),
  /** In milliseconds since 1970. */
  startedAt: z.int(),
  /** `null` while it runs. */
  end: buildEnd.nullable(),
});

/** How the model in a repository's folder is, as far as the app can tell. */
const model = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.enum(["none", "current", "out-of-date", "may-be-incomplete"]),
    path: z.string(),
  }),
  z.strictObject({
    state: z.literal("built-outside"),
    path: z.string(),
    /** In milliseconds since 1970. */
    builtAt: z.int(),
  }),
  z.strictObject({
    state: z.literal("unreadable"),
    path: z.string(),
    /** Why it can't be told, and how to fix that. */
    message: z.string(),
  }),
]);

const pageName = z.enum(["main", "manage"]);

const menuCommand = z.strictObject({
  id: z.string(),
  title: z.string(),
  /** As Electron writes an accelerator. */
  keys: z.string().nullable(),
  isEnabled: z.boolean(),
});

/** What the page can ask the desktop part for. */
export const requests = {
  /**
   * A workspace file that can't be read is a problem beside the others. `open`
   * is the workspace the main window shows, or `null` if none can be shown.
   */
  "workspace.list": {
    params: z.strictObject({}),
    result: z.strictObject({
      found: z.array(workspace),
      open: z.uuid().nullable(),
      problems: z.array(hostError),
    }),
  },
  "workspace.create": {
    params: z.strictObject({ name: workspaceName }),
    result: workspace,
  },
  "workspace.rename": {
    params: z.strictObject({ workspace: z.uuid(), name: workspaceName }),
    result: workspace,
  },
  /** The app forgets the workspace, and no file in its folders changes. */
  "workspace.remove": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: z.void(),
  },
  /**
   * Shows the workspace in the main window instead of Manage Workspaces, and
   * again at the next start.
   */
  "workspace.open": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: z.void(),
  },
  /** As `workspace.open`, from the main window: every window stays open. */
  "workspace.switch": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: z.void(),
  },
  /** Opens Manage Workspaces, at an added folder if one is given. */
  "workspace.manage": {
    params: z.strictObject({ repository: z.uuid().optional() }),
    result: z.void(),
  },
  /** What the application menu offers while the page's window is in front. */
  "menu.show": {
    params: z.strictObject({ page: pageName, commands: z.array(menuCommand) }),
    result: z.void(),
  },
  /** The user picks the folder; `null` when they cancel. */
  "workspace.add": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: repository.nullable(),
  },
  "workspace.drop": {
    params: z.strictObject({ repository: z.uuid() }),
    result: z.void(),
  },
  /**
   * The user picks the folder; `null` when they cancel. The repository is no
   * longer trusted, since the folder can be another one.
   */
  "workspace.locate": {
    params: z.strictObject({ repository: z.uuid() }),
    result: repository.nullable(),
  },
  /**
   * Adds the folder that a repository uses a library from to its workspace.
   * `path` is the folder the user was shown: the answer counts for no other one.
   */
  "workspace.addLibrary": {
    params: z.strictObject({
      repository: z.uuid(),
      library: z.string(),
      path: z.string(),
    }),
    result: repository,
  },
  /**
   * The user allows the app to run Cargo and rust-analyzer there. `path` is the
   * folder they were shown: the answer counts for no other one.
   */
  "workspace.trust": {
    params: z.strictObject({ repository: z.uuid(), path: z.string() }),
    result: repository,
  },
  /**
   * How the workspace was left; `null` before anything was open in it. What
   * can't be read is `null` too, and `workspace.list` then says why.
   */
  "view.read": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: viewState.nullable(),
  },
  /** Answers before the state is on the disk. `workspace.list` tells a failure. */
  "view.save": {
    params: z.strictObject({ workspace: z.uuid(), state: viewState }),
    result: z.void(),
  },
  /** Opens the user's browser, and only while the page answers a click or key. */
  "web.open": {
    params: z.strictObject({ address: browserAddress }),
    result: z.void(),
  },
  /**
   * The paths of a repository's files, relative to it and sorted. From the
   * first time they're listed, the repository's changes arrive as events.
   */
  "files.list": {
    params: z.strictObject({ repository: z.uuid() }),
    result: z.array(z.string()),
  },
  /**
   * `path` is relative to the repository or absolute, and names a file in the
   * repository or one of its libraries.
   */
  "files.read": {
    params: openFile,
    result: fileContent,
  },
  /** The error's message says why the file is no image that a page can show. */
  "files.image": {
    params: openFile,
    result: image,
  },
  /**
   * Those of the files that no longer open and don't come back by themselves.
   * What can't be told now, as of a disk that doesn't answer, isn't gone.
   */
  "files.gone": {
    params: z.strictObject({
      files: z.array(openFile).max(MOST_SAVED_TABS + MOST_SAVED_PLACES),
    }),
    result: z.array(openFile),
  },
  /**
   * Where the name at a place is declared, in the language server's order, and
   * none if it knows of no declaration. `files.read` opens each of them. It can
   * take minutes while the server loads.
   */
  "navigation.declaration": {
    params: place,
    result: z.array(found),
  },
  /**
   * The signature and documentation of the name at a place, as plain text, and
   * `null` if the language server has none. It waits while the server loads.
   */
  "navigation.hover": { params: place, result: z.string().nullable() },
  /**
   * Finds where the name at a place is used in the added repositories. It
   * answers once the declaration is found, and fails without one; the usages
   * come in `usages.found`. It ends the search before it. It can take minutes
   * while a server loads.
   */
  "usages.find": {
    params: z.strictObject({ search, place }),
    result: z.strictObject({
      /** Each of them is told of in `usages.finished`. */
      searching: z.array(z.uuid()),
      /** Why usages can be missing: most are of one that can't be asked. */
      problems: z.array(z.strictObject({ repository: z.uuid(), ...whyNot })),
      /** Whether more repositories can use the parameter searched for. */
      omitsUses: z.boolean(),
    }),
  },
  /** Ends a search that goes on. Nothing more is told of it. */
  "usages.cancel": { params: z.strictObject({ search }), result: z.void() },
  /**
   * Finds the files or the symbols of a workspace whose name has the letters of
   * the query in this order. It answers before anything is found, and ends the
   * search before it. The results come in `names.found`.
   */
  "names.search": {
    params: z.strictObject({
      search,
      workspace: z.uuid(),
      what: z.enum(["files", "symbols"]),
      query: z.string(),
    }),
    result: z.void(),
  },
  /** Ends a search that goes on. Nothing more is told of it. */
  "names.cancel": { params: z.strictObject({ search }), result: z.void() },
  /** Sorted by name, with the standard library last. */
  "libraries.list": {
    params: z.strictObject({ repository: z.uuid() }),
    result: libraries,
  },
  /**
   * The links between a workspace's repositories, one for each two at most. A
   * Rust repository that isn't trusted has none of its own. The changes of its
   * repositories arrive as events, until another workspace's links are listed.
   */
  "links.list": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: links,
  },
  /**
   * Starts the servers of the files that are open, all of them at each request,
   * and keeps them running. `servers.changed` follows, also if nothing changed.
   */
  "servers.keep": {
    params: z.strictObject({ servers: z.array(server) }),
    result: z.void(),
  },
  /** Starts it anew, also after it failed. */
  "servers.restart": {
    params: server,
    result: z.void(),
  },
  /**
   * The user picks the `rust-analyzer` that the app runs in every repository.
   * Those that failed start again with it.
   */
  "servers.pick": {
    params: z.strictObject({}),
    result: z.void(),
  },
  /**
   * Builds the model of a Python repository. It answers once the build has
   * started, and fails while one runs in its folder. The rest comes in
   * `build.changed`.
   */
  "build.start": {
    params: z.strictObject({ repository: z.uuid() }),
    result: z.void(),
  },
  /**
   * Ends the build that runs in a folder, with every program it started, and
   * answers once they have ended. Without such a build it does nothing.
   */
  "build.cancel": {
    params: z.strictObject({ path: z.string() }),
    result: z.void(),
  },
  /**
   * Tells how the model of each Python repository in the workspace is, as
   * `model.changed`, and from then on whenever that can have changed.
   */
  "model.read": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: z.void(),
  },
  /** The newest build of each folder, also of those that run. */
  "build.list": { params: z.strictObject({}), result: z.array(build) },
} satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

/** What the desktop part tells the page without being asked. */
export const events = {
  /** An item of the application menu was chosen: this page runs its command. */
  "command.run": z.strictObject({ page: pageName, id: z.string() }),
  /**
   * The workspaces are no longer what was listed: list them again. The
   * repositories it names are no longer followed: those dropped are gone, and
   * the files of those located have to be listed again.
   */
  "workspace.changed": z.strictObject({
    dropped: z.array(z.uuid()),
    located: z.array(z.uuid()),
  }),
  /**
   * Files and folders that were added, changed or deleted, as paths relative to
   * the repository. A folder stands for everything below it, and `""` for the
   * whole repository: list its files and read the open ones again.
   */
  "files.changed": z.strictObject({
    repository: z.uuid(),
    paths: z.array(z.string()),
  }),
  /**
   * A repository whose files were listed or read isn't followed any longer: list
   * them, or its workspace's links, again.
   */
  "files.unwatched": z.strictObject({
    repository: z.uuid(),
    error: hostError,
  }),
  /**
   * Usages in added repositories, and none in a library. One that wasn't exact
   * can come again as one that is, which counts.
   */
  "usages.found": z.strictObject({
    search,
    usages: z.array(usage).max(MOST_USAGES_AT_ONCE),
  }),
  /** All that this repository's server knows of was told, but for a problem. */
  "usages.finished": z.strictObject({
    search,
    repository: z.uuid(),
    problem: z.strictObject(whyNot).nullable(),
    /** How many it knows of beyond the most that one search gives. */
    omitted: z.int().min(0),
  }),
  /**
   * All that a search by name has found so far, instead of what was told before.
   * It is over once it waits for no repository.
   */
  "names.found": z.strictObject({
    search,
    /** The best of all repositories, the best first. */
    results: z.array(namedPlace).max(MOST_NAMES),
    /** How many were found beyond them. */
    more: z.int().min(0),
    /** Whether a server left some out at its limit, which `more` doesn't count. */
    isCut: z.boolean(),
    /** The repositories whose answer isn't there yet. */
    waiting: z.array(z.uuid()),
    /** Why names of a repository can be missing. */
    problems: z.array(
      z.strictObject({
        repository: z.uuid(),
        ...whyNot,
        /** Whether `workspace.trust` solves it. */
        asksTrust: z.boolean(),
      }),
    ),
  }),
  /** Every language server the app has started, or tried to. */
  "servers.changed": z.array(serverStatus),
  /** A build that started or ended. */
  "build.changed": build,
  /** How a model is now. It can be as it was told before. */
  "model.changed": model,
} satisfies Record<string, z.ZodType>;

export type PageName = z.infer<typeof pageName>;
export type MenuCommand = z.infer<typeof menuCommand>;

export type HostError = z.infer<typeof hostError>;
export type Repository = z.infer<typeof repository>;
export type Workspace = z.infer<typeof workspace>;
export type Library = z.infer<typeof library>;
export type Libraries = z.infer<typeof libraries>;
export type Link = z.infer<typeof link>;
export type Links = z.infer<typeof links>;
export type Place = z.infer<typeof place>;
export type OpenFile = z.infer<typeof openFile>;
export type SavedPlace = z.infer<typeof savedPlace>;
export type SavedTab = z.infer<typeof savedTab>;
export type SavedTree = z.infer<typeof savedTree>;
export type ViewState = z.infer<typeof viewState>;
export type Found = z.infer<typeof found>;
export type Usage = z.infer<typeof usage>;
export type NamedPlace = z.infer<typeof namedPlace>;
export type FileContent = z.infer<typeof fileContent>;
export type RepositoryImage = z.infer<typeof image>;
export type ImageType = RepositoryImage["type"];

export type Language = z.infer<typeof language>;
export type ServerState = z.infer<typeof serverState>;
export type ServerStatus = z.infer<typeof serverStatus>;

export type Build = z.infer<typeof build>;
export type Model = z.infer<typeof model>;
export type BuildEnd = z.infer<typeof buildEnd>;
export type BuildProblem = z.infer<typeof buildProblem>;

export type RequestName = keyof typeof requests;
export type Params<N extends RequestName> = z.infer<
  (typeof requests)[N]["params"]
>;
export type Result<N extends RequestName> = z.infer<
  (typeof requests)[N]["result"]
>;
export type Reply<T> = { ok: true; value: T } | { ok: false; error: HostError };

export type EventName = keyof typeof events;
export type Payload<E extends EventName> = z.infer<(typeof events)[E]>;

/** The desktop part's answer to each request. */
export type Handlers = {
  [N in RequestName]: (params: Params<N>) => Promise<Result<N>>;
};

/** The desktop part, as the page sees it. */
export interface Host {
  request<N extends RequestName>(
    name: N,
    params: Params<N>,
  ): Promise<Reply<Result<N>>>;
  /** Returns the function that stops listening. */
  on<E extends EventName>(
    event: E,
    listener: (payload: Payload<E>) => void,
  ): () => void;
}

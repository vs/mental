import type {
  EventName,
  Host,
  Params,
  Payload,
  Reply,
  Repository,
  RequestName,
  Result,
  Workspace,
} from "../../host/contract.ts";

/** What the page asks for without a press. */
const UNPRESSED: RequestName[] = [
  "menu.show",
  "workspace.list",
  "view.read",
  "view.save",
  "files.gone",
  "links.list",
  "servers.keep",
  "build.list",
  "model.read",
];

export type Answers = {
  [N in RequestName]: (params: Params<N>) => Reply<Result<N>>;
};

/** Answers a test can hold back, or break off by throwing. */
export type LiveAnswers = {
  [N in RequestName]: (
    params: Params<N>,
  ) => Reply<Result<N>> | Promise<Reply<Result<N>>>;
};

export const shared: Repository = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
  name: "shared",
  path: "/code/shared",
  shownPath: "/code/shared",
  languages: ["python"],
  state: "present",
  trusted: false,
};

export const missingSvcLive: Repository = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c002",
  name: "svc-live",
  path: "/code/svc-live",
  shownPath: "/code/svc-live",
  languages: [],
  state: "missing",
  trusted: false,
};

export const services: Workspace = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c003",
  name: "Services",
  repositories: [shared, missingSvcLive],
};

export const tools: Workspace = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c005",
  name: "Tools",
  repositories: [],
};

/** One recorded answer to every request. */
export const recorded: Answers = {
  "workspace.list": () => ({
    ok: true,
    value: { found: [services], open: services.id, problems: [] },
  }),
  "workspace.create": ({ name }) => ({
    ok: true,
    value: {
      id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c004",
      name,
      repositories: [],
    },
  }),
  "workspace.rename": ({ name }) => ({
    ok: true,
    value: { ...services, name },
  }),
  "workspace.remove": () => ({ ok: true, value: undefined }),
  "workspace.open": () => ({ ok: true, value: undefined }),
  "workspace.switch": () => ({ ok: true, value: undefined }),
  "workspace.manage": () => ({ ok: true, value: undefined }),
  "menu.show": () => ({ ok: true, value: undefined }),
  "workspace.add": () => ({ ok: true, value: shared }),
  "workspace.drop": () => ({ ok: true, value: undefined }),
  "workspace.locate": () => ({
    ok: true,
    value: { ...missingSvcLive, languages: ["python"], state: "present" },
  }),
  "workspace.addLibrary": ({ path }) => ({
    ok: true,
    value: { ...missingSvcLive, name: "beside", path, state: "present" },
  }),
  "workspace.trust": () => ({ ok: true, value: { ...shared, trusted: true } }),
  "view.read": () => ({ ok: true, value: null }),
  "view.save": () => ({ ok: true, value: undefined }),
  "files.gone": () => ({ ok: true, value: [] }),
  "files.list": () => ({
    ok: true,
    value: ["pyproject.toml", "src/shared/client.py"],
  }),
  "files.read": () => ({
    ok: true,
    value: { kind: "text", text: "class Client:\n    pass\n", highlight: true },
  }),
  "files.image": () => ({
    ok: true,
    value: { type: "image/gif", bytes: new Uint8Array() },
  }),
  "web.open": () => ({ ok: true, value: undefined }),
  "navigation.declaration": (place) => ({
    ok: true,
    value: [{ place, installedCopy: null, problem: null }],
  }),
  "navigation.hover": () => ({ ok: true, value: "class Client" }),
  "usages.find": () => ({
    ok: true,
    value: { searching: [shared.id], problems: [], omitsUses: false },
  }),
  "usages.cancel": () => ({ ok: true, value: undefined }),
  "names.search": () => ({ ok: true, value: undefined }),
  "names.cancel": () => ({ ok: true, value: undefined }),
  "libraries.list": () => ({
    ok: true,
    value: {
      found: [
        {
          name: "alib",
          version: "1.2.0",
          direct: true,
          standard: false,
          root: "/code/shared/.venv/lib/python3.13/site-packages",
          files: ["alib-1.2.0.dist-info/METADATA", "alib/__init__.py"],
          localPath: null,
        },
      ],
      problems: [],
    },
  }),
  "links.list": () => ({
    ok: true,
    value: { found: [], problems: [] },
  }),
  "servers.keep": () => ({ ok: true, value: undefined }),
  "servers.restart": () => ({ ok: true, value: undefined }),
  "servers.pick": () => ({ ok: true, value: undefined }),
  "build.start": () => ({ ok: true, value: undefined }),
  "build.cancel": () => ({ ok: true, value: undefined }),
  "model.read": () => ({ ok: true, value: undefined }),
  "build.list": () => ({ ok: true, value: [] }),
};

export interface RecordedHost extends Host {
  /** What presses asked for so far. */
  asked: [RequestName, unknown][];
  /** Sends an event to the page. */
  tell<E extends EventName>(event: E, payload: Payload<E>): void;
}

/**
 * A host with no desktop part behind it. Its answers and events are copies, as
 * they are between the desktop part and the page.
 */
export function recordedHost(answers: LiveAnswers): RecordedHost {
  const events = new EventTarget();
  const asked: RecordedHost["asked"] = [];
  return {
    asked,
    request: async (name, params) => {
      if (!UNPRESSED.includes(name)) asked.push([name, params]);
      return structuredClone(await answers[name](params));
    },
    on: (event, listener) => {
      const hear = (told: Event) => listener((told as CustomEvent).detail);
      events.addEventListener(event, hear);
      return () => events.removeEventListener(event, hear);
    },
    tell: (event, payload) => {
      const detail = structuredClone(payload);
      events.dispatchEvent(new CustomEvent(event, { detail }));
    },
  };
}

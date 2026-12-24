import type {
  Host,
  Params,
  Reply,
  Repository,
  RequestName,
  Result,
  Workspace,
} from "../../host/contract.ts";

export type Answers = {
  [N in RequestName]: (params: Params<N>) => Reply<Result<N>>;
};

export const shared: Repository = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c001",
  name: "shared",
  path: "/code/shared",
  languages: ["python"],
  state: "present",
  trusted: false,
};

export const missingSvcLive: Repository = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c002",
  name: "svc-live",
  path: "/code/svc-live",
  languages: [],
  state: "missing",
  trusted: false,
};

export const services: Workspace = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c003",
  name: "Services",
  repositories: [shared, missingSvcLive],
};

/** One recorded answer to every request. */
export const recorded: Answers = {
  "workspace.list": () => ({
    ok: true,
    value: { found: [services], problems: [] },
  }),
  "workspace.create": ({ name }) => ({
    ok: true,
    value: {
      id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c004",
      name,
      repositories: [],
    },
  }),
  "workspace.link": () => ({ ok: true, value: shared }),
  "workspace.unlink": () => ({ ok: true, value: undefined }),
  "workspace.locate": () => ({
    ok: true,
    value: { ...missingSvcLive, languages: ["python"], state: "present" },
  }),
  "files.list": () => ({
    ok: true,
    value: ["pyproject.toml", "src/shared/client.py"],
  }),
  "files.read": () => ({
    ok: true,
    value: { kind: "text", text: "class Client:\n    pass\n", highlight: true },
  }),
};

/**
 * A host with no desktop part behind it, which sends no events. Its answers are
 * copies, as they are between the desktop part and the page.
 */
export function recordedHost(answers: Answers): Host {
  return {
    request: async (name, params) => structuredClone(answers[name](params)),
    on: () => () => {},
  };
}

import { z } from "zod";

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

const repository = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  path: z.string(),
  languages: z.array(z.enum(["python", "rust"])),
  state: z.enum(["present", "missing"]),
  /** Only in a trusted repository does the app run Cargo or rust-analyzer. */
  trusted: z.boolean(),
});

const workspace = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  repositories: z.array(repository),
});

/** What the page can ask the desktop part for. */
export const requests = {
  /** A workspace file that can't be read is a problem beside the others. */
  "workspace.list": {
    params: z.strictObject({}),
    result: z.strictObject({
      found: z.array(workspace),
      problems: z.array(hostError),
    }),
  },
  "workspace.create": {
    params: z.strictObject({
      name: z.string().trim().min(1, "Type a name for the workspace."),
    }),
    result: workspace,
  },
  /** The user picks the folder; `null` when they cancel. */
  "workspace.link": {
    params: z.strictObject({ workspace: z.uuid() }),
    result: repository.nullable(),
  },
  "workspace.unlink": {
    params: z.strictObject({ repository: z.uuid() }),
    result: z.void(),
  },
  /** The user picks the folder; `null` when they cancel. */
  "workspace.locate": {
    params: z.strictObject({ repository: z.uuid() }),
    result: repository.nullable(),
  },
} satisfies Record<string, { params: z.ZodType; result: z.ZodType }>;

/** What the desktop part tells the page without being asked. */
export const events = {} satisfies Record<string, z.ZodType>;

export type HostError = z.infer<typeof hostError>;
export type Repository = z.infer<typeof repository>;
export type Workspace = z.infer<typeof workspace>;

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

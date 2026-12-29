import { basename, join } from "node:path";
import { onTestFinished, vi } from "vitest";
import { type Launched, launchTy } from "../../desktop/servers/launch.ts";
import { ServerPool } from "../../desktop/servers/pool.ts";
import type { WorkspaceRepository } from "../../desktop/trust.ts";
import { SYSTEM_WAIT } from "./limits.ts";
import { type ServerPlan, standInServer } from "./servers.ts";

/**
 * A pool whose servers follow these plans, each by the name of its repository's
 * folder, with `.rs` after it for Rust.
 */
export async function standInPool(
  root: string,
  plans: Record<string, ServerPlan>,
  limits: ConstructorParameters<typeof ServerPool>[2] = {},
) {
  const caches = join(root, "caches");
  const servers = new Map(
    await Promise.all(
      Object.entries(plans).map(
        async ([name, plan]) =>
          [
            name,
            await standInServer(join(root, "servers", name), [plan]),
          ] as const,
      ),
    ),
  );
  const serverOf = (name: string) => {
    const server = servers.get(name);
    if (!server) throw new Error(`No server for ${name}.`);
    return server;
  };
  const launcher =
    (ending: string) =>
    async (
      repository: WorkspaceRepository,
      signal: AbortSignal,
    ): Promise<Launched> => {
      const { program } = serverOf(`${basename(repository.path)}${ending}`);
      return launchTy(program, caches, repository, signal);
    };
  const pool = new ServerPool(
    { python: launcher(""), rust: launcher(".rs") },
    () => {},
    limits,
  );
  onTestFinished(() => pool.stopAll());
  return {
    pool,
    caches,
    received: (name: string) => serverOf(name).received(),
    starts: (name: string) => serverOf(name).starts(),
    /** Settles once a server got a message of this method. */
    got: (name: string, method: string) =>
      vi.waitFor(
        async () => {
          const received = await serverOf(name).received();
          const methods = received.map((each) => each.method);
          if (!methods.includes(method)) {
            throw new Error(`${name} got ${methods.join(", ")} so far.`);
          }
        },
        { ...SYSTEM_WAIT, interval: 20 },
      ),
  };
}

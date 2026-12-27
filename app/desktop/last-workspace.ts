import { join } from "node:path";
import { z } from "zod";
import { SavedFile } from "./saved-file.ts";

/** Which workspace was open last. The one it names can be gone. */
export function lastWorkspaceFile(dataFolder: string) {
  return new SavedFile({
    path: join(dataFolder, "last-workspace.json"),
    schema: z.strictObject({ format: z.literal(1), workspace: z.uuid() }),
    holds: "which workspace was open last",
    renew: "open a workspace",
  });
}

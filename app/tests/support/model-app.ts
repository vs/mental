import { onTestFinished } from "vitest";
import { desktopHandlers } from "../../desktop/handlers.ts";
import type { Model } from "../../host/contract.ts";
import { untilSo } from "./heard-events.ts";
import { linkFolders } from "./linked-folders.ts";
import { standInWindows } from "./stand-in-windows.ts";

/** Every model that is told of, and a wait for this many. */
export function heardModels() {
  const heard: Model[] = [];
  const { look, until } = untilSo();
  return {
    heard,
    tell(model: Model) {
      heard.push(model);
      look();
    },
    async models(count: number): Promise<Model[]> {
      await until(() => heard.length >= count);
      return heard;
    },
  };
}

/** The desktop part with folders linked, and what it tells of their models. */
export async function modelApp(
  root: string,
  folders: string[],
  own: { mentalc?: string; betweenReadsMs?: number } = {},
) {
  const { store, workspace, idOf } = await linkFolders(root, folders);
  const { heard, tell, models } = heardModels();
  let picked = "";
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      send: (event, payload) =>
        event === "model.changed" && tell(payload as Model),
      pickFolder: async () => picked,
    }),
    { mentalc: "/none", ...own },
  );
  onTestFinished(stop);
  return {
    store,
    handlers,
    idOf,
    heard,
    models,
    read: () => handlers["model.read"]({ workspace }),
    follow: () => handlers["links.list"]({ workspace }),
    /** The user picks this folder from now on. */
    pick(folder: string) {
      picked = folder;
    },
  };
}

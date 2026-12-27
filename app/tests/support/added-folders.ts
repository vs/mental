import { basename, join } from "node:path";
import { WorkspaceStore } from "../../desktop/workspaces.ts";

/** A store whose one workspace has these folders, each told of by its name. */
export async function linkFolders(root: string, folders: string[]) {
  const store = new WorkspaceStore(join(root, "data"));
  const { id: workspace } = await store.create("Tools");
  const names = new Map<string, string>();
  for (const folder of folders) {
    names.set((await store.link(workspace, folder)).id, basename(folder));
  }
  return {
    store,
    workspace,
    nameOf: (id: string) => names.get(id) as string,
    idOf: (name: string) =>
      [...names].find(([, each]) => each === name)?.[0] as string,
  };
}

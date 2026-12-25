import { vi } from "vitest";
import { awaitWatches, watchRepository } from "../../desktop/files/watch.ts";

type Watch = typeof watchRepository;

/** The folders that the app follows now, and how each tells of its changes. */
const followed = new Map<string, Parameters<Watch>[1]>();

function followWith(watch: Watch): void {
  vi.mocked(watchRepository).mockImplementation((folder, onChange, onEnd) => {
    const stop = watch(folder, onChange, (failure) => {
      followed.delete(folder);
      onEnd(failure);
    });
    followed.set(folder, onChange);
    return () => {
      followed.delete(folder);
      stop();
    };
  });
}

/** Starts no real watch: the app hears only what `tellChange` says. */
export function followNothing(): void {
  followed.clear();
  followWith(() => () => {});
  vi.mocked(awaitWatches).mockReturnValue();
}

/** Watches folders for real, which blocks a test for as long as macOS is busy. */
export async function followFolders(): Promise<void> {
  const real = await vi.importActual<{
    watchRepository: Watch;
    awaitWatches: typeof awaitWatches;
  }>("../../desktop/files/watch.ts");
  followWith(real.watchRepository);
  vi.mocked(awaitWatches).mockImplementation(real.awaitWatches);
}

/** Tells the app of a change, for which macOS can take minutes. */
export function tellChange(folder: string, path: string): void {
  const tell = followed.get(folder);
  if (!tell) throw new Error(`The app doesn't follow ${folder}.`);
  tell([path]);
}

export const foldersFollowed = () => [...followed.keys()].sort();

import { vi } from "vitest";
import { type Following, follow } from "../../desktop/files/follow.ts";

type Follow = Following["follow"];

/** The folders that the app follows now, and how each tells of its changes. */
const followed = new Map<string, Parameters<Follow>[1]>();

function followWith(real: Follow): void {
  vi.mocked(follow).mockImplementation((folder, onChange, onEnd) => {
    const { started, stop } = real(folder, onChange, (failure) => {
      followed.delete(folder);
      onEnd(failure);
    });
    followed.set(folder, onChange);
    return {
      started,
      stop: () => {
        followed.delete(folder);
        stop();
      },
    };
  });
}

/** A watch that starts at once and tells nothing. */
export const quietWatch = () => ({ started: Promise.resolve(), stop() {} });

/** Starts no real watch: the app hears only what `tellChange` says. */
export function followNothing(): void {
  followed.clear();
  followWith(quietWatch);
}

/** Follows folders for real, as late as macOS tells of them. */
export async function followFolders(): Promise<void> {
  const real = await vi.importActual<{ follow: Follow }>(
    "../../desktop/files/follow.ts",
  );
  followWith(real.follow);
}

/** Tells the app of a change, for which macOS can take minutes. */
export function tellChange(folder: string, path: string): void {
  const tell = followed.get(folder);
  if (!tell) throw new Error(`The app doesn't follow ${folder}.`);
  tell([path]);
}

export const foldersFollowed = () => [...followed.keys()].sort();

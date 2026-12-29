import { onTestFinished, vi } from "vitest";
import type { Failure } from "../../desktop/failure.ts";
import { type Following, follow } from "../../desktop/files/follow.ts";

type Follow = Following["follow"];

/** The folders that the app follows now, and how each tells of its changes and its end. */
const followed = new Map<
  string,
  { change: Parameters<Follow>[1]; end: Parameters<Follow>[2] }
>();

function followWith(real: Follow): void {
  vi.mocked(follow).mockImplementation((folder, onChange, onEnd) => {
    const end = (failure: Failure) => {
      followed.delete(folder);
      onEnd(failure);
    };
    const { started, stop } = real(folder, onChange, end);
    followed.set(folder, { change: onChange, end });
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

/** Follows folders for real until the test ends, as late as macOS tells of them. */
export async function followFolders(): Promise<void> {
  const real = await vi.importActual<Following>(
    "../../desktop/files/follow.ts",
  );
  onTestFinished(real.endFollowing);
  followWith(real.follow);
}

/** Tells the app of a change, for which macOS can take minutes. */
export function tellChange(folder: string, path: string): void {
  watchOf(folder).change([path]);
}

/** Ends the watch of a folder, as when the folder is gone. */
export function endWatch(folder: string, failure: Failure): void {
  watchOf(folder).end(failure);
}

function watchOf(folder: string) {
  const watch = followed.get(folder);
  if (!watch) throw new Error(`The app doesn't follow ${folder}.`);
  return watch;
}

export const foldersFollowed = () => [...followed.keys()].sort();

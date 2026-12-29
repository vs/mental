import { useEffect, useState } from "react";
import type {
  Host,
  OpenFile,
  Payload,
  RepositoryImage,
} from "../host/contract.ts";
import { brokenOff } from "./answers.ts";
import { isChanged } from "./open-files.ts";
import { isTooRepeated, MOST_COPIES } from "./repeated.ts";
import { tabId } from "./state/tabs.ts";

/** What a page shows for an image of a repository or a library. */
export type Picture =
  | { state: "reading" }
  | { state: "failed"; why: string }
  | { state: "shown"; url: string; width: number; height: number };

export type Pictures = ReturnType<typeof picturesOf>;

/** Different ones. */
export const MOST_PICTURES = 1_000;
/** In bytes, of all the images of a page. */
export const MOST_PICTURED = 100_000_000;
/** A small file can say that it has more than the memory holds. */
export const MOST_PIXELS = 100_000_000;
const MOST_READ_AT_ONCE = 4;
/** The width of a page's column, in which an image is shown. */
const WIDEST_SHOWN = 700;
/** The browser lays the page out anew each time, which can take 0.2 s. */
const DRAWN_EVERY_MS = 100;

const READING: Picture = { state: "reading" };
const failed = (why: string): Picture => ({ state: "failed", why });
const TOO_MANY = failed(
  `Only ${MOST_PICTURES.toLocaleString("en")} images show in a page.`,
);
const TOO_LARGE = failed(
  `The app shows up to ${MOST_PICTURED / 1_000_000} MB of images in a page, and this one has more.`,
);

/** The images of a page, which are given back once nothing shows them. */
export function usePictures(host: Host): Pictures {
  const [pictures] = useState(() => picturesOf(host));
  useEffect(
    () => host.on("files.changed", pictures.onChanged),
    [host, pictures],
  );
  useEffect(() => {
    const lessMotion = matchMedia(LESS_MOTION);
    lessMotion.addEventListener("change", pictures.onMotionAsked);
    return () =>
      lessMotion.removeEventListener("change", pictures.onMotionAsked);
  }, [pictures]);
  return pictures;
}

const LESS_MOTION = "(prefers-reduced-motion: reduce)";

interface Held {
  file: OpenFile;
  shownBy: Set<() => void>;
  picture: Picture;
  bytes: number;
  /** The room that it lacks among the others, if that is known. */
  lacks: number;
  isReading: boolean;
  /** It changed while it was read. */
  isOutdated: boolean;
}

type Kept = Map<string, Held>;

function picturesOf(host: Host) {
  const all: Kept = new Map();
  /** Those of them that get their turn once others are left. */
  const beyond = new Set<Held>();
  const read = readerOf(host, all, beyond, () => offerRoomSoon("freed"));
  const hasRoom = () => all.size - beyond.size < MOST_PICTURES;

  function leave(held: Held): void {
    if (held.shownBy.size > 0 || !isIn(all, held)) return;
    all.delete(tabId(held.file));
    giveBack(held.picture);
    beyond.delete(held);
    offerRoomSoon("freed");
  }

  const offerRoomSoon = together(() => {
    const free = MOST_PICTURED - bytesOf(all);
    for (const held of beyond) if (hasRoom() && held.lacks <= free) read(held);
  });

  return {
    of: (file: OpenFile): Picture => all.get(tabId(file))?.picture ?? READING,
    /** Returns what ends it. */
    show(file: OpenFile, onChange: () => void): () => void {
      const held = all.get(tabId(file)) ?? newlyHeld(file);
      if (!isIn(all, held)) {
        all.set(tabId(file), held);
        beyond.add(held);
        if (hasRoom()) read(held);
        else held.picture = TOO_MANY;
      }
      held.shownBy.add(onChange);
      return () => {
        held.shownBy.delete(onChange);
        // Another part of a page that is drawn anew can take it over.
        queueMicrotask(() => leave(held));
      };
    },
    onChanged(change: Payload<"files.changed">): void {
      for (const held of all.values()) {
        if (!isChanged(held.file, change)) continue;
        held.lacks = 0;
        if (hasRoom() || !beyond.has(held)) read(held);
      }
    },
    onMotionAsked(): void {
      for (const held of all.values()) if (!beyond.has(held)) read(held);
    },
  };
}

/**
 * Reads those that have room, a few at once, and tells who shows them. One that
 * is smaller than before frees room.
 */
function readerOf(
  host: Host,
  all: Kept,
  beyond: Set<Held>,
  onFreed: () => void,
): (held: Held) => void {
  const readInTurn = inTurn(MOST_READ_AT_ONCE);
  const tellSoon = together((held: Held) => {
    for (const tell of held.shownBy) tell();
  });
  function replace(held: Held, picture: Picture): void {
    const isStillHeld = isIn(all, held);
    if (isStillHeld && held.lacks > 0) beyond.add(held);
    giveBack(isStillHeld ? held.picture : picture);
    held.picture = picture;
    tellSoon(held);
  }
  return function read(held) {
    beyond.delete(held);
    held.isOutdated = held.isReading;
    if (held.isReading) return;
    held.isReading = true;
    readInTurn(async () => {
      if (!isIn(all, held)) return;
      const { bytes } = held;
      const picture = await readPicture(host, held, all).finally(() => {
        held.isReading = false;
      });
      replace(held, picture);
      if (held.bytes < bytes) onFreed();
      if (held.isOutdated) read(held);
    });
  };
}

const isIn = (all: Kept, held: Held) => all.get(tabId(held.file)) === held;

const newlyHeld = (file: OpenFile): Held => ({
  ...{ file, shownBy: new Set(), picture: READING },
  ...{ bytes: 0, lacks: 0, isReading: false, isOutdated: false },
});

const bytesOf = (all: Kept) =>
  [...all.values()].reduce((sum, { bytes }) => sum + bytes, 0);

/** Tells of all that came since the first one at once. */
function together<Told>(tell: (told: Told) => void): (told: Told) => void {
  const waiting = new Set<Told>();
  return (told) => {
    if (waiting.size === 0) {
      setTimeout(() => {
        for (const each of waiting) tell(each);
        waiting.clear();
      }, DRAWN_EVERY_MS);
    }
    waiting.add(told);
  };
}

/** Starts each work once fewer than `most` are going. */
function inTurn(most: number): (work: () => Promise<void>) => void {
  const waiting: (() => Promise<void>)[] = [];
  let going = 0;
  async function next(): Promise<void> {
    const work = going < most && waiting.shift();
    if (!work) return;
    going += 1;
    try {
      await work();
    } finally {
      going -= 1;
      void next();
    }
  }
  return (work) => {
    waiting.push(work);
    void next();
  };
}

async function readPicture(
  host: Host,
  held: Held,
  all: Kept,
): Promise<Picture> {
  const { repository, path } = held.file;
  const reply = await host
    .request("files.image", { repository, path })
    .catch(brokenOff);
  held.bytes = 0;
  held.lacks = 0;
  if (!reply.ok) return failed(reply.error.message);
  const { length } = reply.value.bytes;
  if (bytesOf(all) + length > MOST_PICTURED) {
    held.lacks = length;
    return TOO_LARGE;
  }
  // Before it is drawn, for the others that are read at the same time.
  held.bytes = length;
  return pictureOf(reply.value);
}

function giveBack(picture: Picture): void {
  if (picture.state === "shown") URL.revokeObjectURL(picture.url);
}

const DAMAGED = failed("The image is damaged or empty.");
const MOVING = failed(
  "The image may move, which the system asks to avoid, and it can't be drawn still.",
);
const TOO_REPEATED = failed(
  `The image repeats its parts more than ${MOST_COPIES.toLocaleString("en")} times, which would take too long to draw.`,
);

/** It is measured first, so that the text around it moves only once. */
async function pictureOf({ type, bytes }: RepositoryImage): Promise<Picture> {
  if (type === "image/svg+xml" && isTooRepeated(bytes)) return TOO_REPEATED;
  const image = new Image();
  const picture = await loaded(image, new Blob([bytes], { type }));
  if (picture.state !== "shown") return picture;
  if (!matchMedia(LESS_MOTION).matches) return picture;
  if (!(await canMove({ type, bytes }))) return picture;
  const still = await firstLookOf(image);
  giveBack(picture);
  return still ? { ...picture, url: URL.createObjectURL(still) } : MOVING;
}

async function loaded(image: HTMLImageElement, blob: Blob): Promise<Picture> {
  const url = URL.createObjectURL(blob);
  const isLoaded = await new Promise<boolean>((resolve) => {
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
  const { naturalWidth: width, naturalHeight: height } = image;
  if (isLoaded && width * height > 0 && width * height <= MOST_PIXELS) {
    return { state: "shown", url, width, height };
  }
  URL.revokeObjectURL(url);
  if (width * height <= MOST_PIXELS) return DAMAGED;
  const size = `${width.toLocaleString("en")} × ${height.toLocaleString("en")}`;
  return failed(
    `The image has ${size} pixels, and the app shows up to ${MOST_PIXELS / 1_000_000} million.`,
  );
}

async function canMove({ type, bytes }: RepositoryImage): Promise<boolean> {
  // What moves in it can be said in too many ways to look for them.
  if (type === "image/svg+xml") return true;
  const decoder = new ImageDecoder({ type, data: bytes });
  try {
    await decoder.tracks.ready;
    return decoder.tracks.selectedTrack?.animated === true;
  } catch {
    return true;
  } finally {
    decoder.close();
  }
}

/** `null` for one that holds a page, or has a side too long for a drawing. */
async function firstLookOf(image: HTMLImageElement): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  const { naturalWidth: width, naturalHeight: height } = image;
  const scale = Math.min(
    devicePixelRatio * Math.min(1, WIDEST_SHOWN / width),
    Math.sqrt(MOST_PIXELS / (width * height)),
  );
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
  try {
    return await new Promise((resolve) => canvas.toBlob(resolve));
  } catch {
    return null;
  }
}

import type { Found, Place, Reply } from "../../host/contract.ts";
import { shared } from "./recorded-host.ts";

export type Answer = Reply<Found[]> | Promise<Reply<Found[]>>;

/** A place in `shared`, by the line that the editor shows. */
export const placeIn = (path: string, line: number, column = 0): Place => ({
  repository: shared.id,
  path,
  line: line - 1,
  column,
});

export const direct = (path: string, line: number): Found => ({
  place: placeIn(path, line),
  installedCopy: null,
  problem: null,
});

export const found = (...value: Found[]): Reply<Found[]> => ({
  ok: true,
  value,
});

/** An answer that the test gives later. */
export function held() {
  const { promise, resolve } = Promise.withResolvers<Reply<Found[]>>();
  return { answer: promise, give: resolve };
}

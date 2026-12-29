import type { EventName, NamedPlace, Payload } from "../../host/contract.ts";
import { untilSo } from "./heard-events.ts";

type Told = Payload<"names.found">;

/** A file, or a symbol with what tells it from its namesakes, in one line. */
export function inShort(
  { place, symbol }: NamedPlace,
  nameOf: (repository: string) => string,
): string {
  const at = `${nameOf(place.repository)} ${place.path}`;
  if (!symbol) return at;
  const { name, kind, container } = symbol;
  const whole = container === null ? name : `${container}.${name}`;
  return `${kind} ${whole} ${at}:${place.line}:${place.column}`;
}

/** Keeps what the desktop part tells of its searches by name. */
export function heardNames() {
  const told: Told[] = [];
  const { look, until } = untilSo();
  const of = (search: string) => told.filter((each) => each.search === search);
  return {
    hear: (event: EventName, payload: unknown) => {
      if (event === "names.found") told.push(payload as Told);
      look();
    },
    until,
    told,
    of,
    /** The last word on a search, once nothing of it is waited for. */
    ended: async (search: string): Promise<Told> => {
      await until(() => of(search).at(-1)?.waiting.length === 0);
      return of(search).at(-1) as Told;
    },
  };
}

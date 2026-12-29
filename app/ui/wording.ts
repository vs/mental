import type { Language } from "../host/contract.ts";

const MOST_NAMED = 3;

export function listed(names: string[]): string {
  const more = names.length - MOST_NAMED;
  const parts =
    more > 0 ? [...names.slice(0, MOST_NAMED), `${more} more`] : names;
  return new Intl.ListFormat("en-GB").format(parts);
}

export const counted = (count: number, one: string, more: string) =>
  `${count.toLocaleString("en")} ${count === 1 ? one : more}`;

export const folderCount = (repositories: unknown[]): string =>
  counted(repositories.length, "folder", "folders");

export const LANGUAGE_NAMES: Record<Language, string> = {
  python: "Python",
  rust: "Rust",
};

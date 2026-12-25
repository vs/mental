import { relative } from "node:path";
import { listFiles } from "../files/tree.ts";
import type { LinkedRepository } from "../trust.ts";

/**
 * The files that the tree shows, kept from one letter of a query to the next. A
 * list is kept only while its repository is followed, and until it changes.
 */
export class FileNames {
  readonly #isFollowed: (repository: string) => boolean;
  readonly #lists = new Map<string, Promise<string[]>>();

  constructor(isFollowed: (repository: string) => boolean) {
    this.#isFollowed = isFollowed;
  }

  of(repository: LinkedRepository): Promise<string[]> {
    const { id } = repository;
    const known = this.#lists.get(id);
    if (known) return known;
    const list = listFiles(repository);
    this.#lists.set(id, list);
    const drop = () => this.forget(id);
    list.then(this.#isFollowed(id) ? () => {} : drop, drop);
    return list;
  }

  forget(repository: string): void {
    this.#lists.delete(repository);
  }
}

/** Without those of the repositories linked inside it, which list their own. */
export function ownFiles(
  files: string[],
  { path }: LinkedRepository,
  around: LinkedRepository[],
): string[] {
  const inner = around
    .map((each) => relative(path, each.path).normalize("NFC"))
    .filter((each) => each !== "")
    .map((each) => `${each}/`);
  return files.filter((file) => !inner.some((each) => file.startsWith(each)));
}

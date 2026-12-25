import { pathToFileURL } from "node:url";
import type { Language } from "../../host/contract.ts";
import type { Connection } from "./connection.ts";

/** A file as the page shows it, which can differ from what is on the disk. */
export interface Document {
  path: string;
  language: Language;
  text: string;
}

interface Open {
  text: string;
  version: number;
  users: number;
}

/**
 * The files that one run of a server reads from the app and not from the disk.
 * It counts lines and columns in them as the page does: servers disagree on a
 * byte order mark and on a CR alone, which the app's text doesn't have.
 */
export class Documents {
  readonly #tell: Connection["tell"];
  readonly #open = new Map<string, Open>();

  constructor(tell: Connection["tell"]) {
    this.#tell = tell;
  }

  /** Gives the function that closes it, once nothing else has it open. */
  open({ path, language, text: shown }: Document): () => void {
    const text = shown.replaceAll(/\r\n?/g, "\n");
    const { href: uri } = pathToFileURL(path);
    const open = this.#open.get(uri) ?? { text, version: 1, users: 0 };
    this.#open.set(uri, open);
    if (open.users === 0) {
      this.#tell("textDocument/didOpen", {
        textDocument: { uri, languageId: language, version: 1, text },
      });
    } else if (open.text !== text) {
      open.text = text;
      open.version += 1;
      this.#tell("textDocument/didChange", {
        textDocument: { uri, version: open.version },
        contentChanges: [{ text }],
      });
    }
    open.users += 1;
    return () => {
      open.users -= 1;
      if (open.users > 0) return;
      this.#open.delete(uri);
      this.#tell("textDocument/didClose", { textDocument: { uri } });
    };
  }
}

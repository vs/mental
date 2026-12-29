import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { Readable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import {
  AbstractMessageReader,
  type CancellationToken,
  CancellationTokenSource,
  createMessageConnection,
  type DataCallback,
  type Disposable,
  ErrorCodes,
  ResponseError,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import { Failure } from "../failure.ts";
import { answerWithin, unlessAborted } from "../limit.ts";

const LARGEST_HEADER_BYTES = 1_000;
const HEADER_END = "\r\n\r\n";
/** The protocol's code for an answer that a change of a file overtook. */
const CONTENT_MODIFIED = -32801;
const BEFORE_ASKING_AGAIN_MS = 50;
const LENGTH = /^Content-Length: *([1-9]\d*)$/im;

/** The library's own reader holds a message of any length, whole or not. */
class LimitedReader extends AbstractMessageReader {
  readonly #stream: Readable;
  readonly #largestBytes: number;
  #header = Buffer.alloc(0);
  #body: Buffer[] = [];
  #left = 0;

  constructor(stream: Readable, largestBytes: number) {
    super();
    this.#stream = stream;
    this.#largestBytes = largestBytes;
  }

  listen(callback: DataCallback): Disposable {
    const take = (chunk: Buffer) => {
      try {
        this.#take(chunk, callback);
      } catch (error) {
        this.fireError(error);
      }
    };
    this.#stream.on("data", take);
    return { dispose: () => this.#stream.off("data", take) };
  }

  #take(chunk: Buffer, callback: DataCallback): void {
    let rest: Buffer | undefined = chunk;
    while (rest?.length) {
      if (this.#left === 0) rest = this.#afterHeader(rest);
      else rest = this.#afterBody(rest, callback);
    }
  }

  /** `undefined` while the header goes on. */
  #afterHeader(chunk: Buffer): Buffer | undefined {
    const held = this.#header.length;
    const start = chunk.subarray(0, LARGEST_HEADER_BYTES + 1);
    const seen = Buffer.concat([this.#header, start]);
    const end = seen.indexOf(HEADER_END);
    if (end === -1) {
      if (seen.length > LARGEST_HEADER_BYTES) {
        throw new Error("something that isn't a message");
      }
      this.#header = seen;
      return undefined;
    }
    this.#header = Buffer.alloc(0);
    const [, length] = LENGTH.exec(seen.toString("latin1", 0, end)) ?? [];
    if (length === undefined) throw new Error("a message without a length");
    this.#left = Number(length);
    if (this.#left > this.#largestBytes) {
      throw new Error(`a message of ${length} bytes`);
    }
    return chunk.subarray(end + HEADER_END.length - held);
  }

  #afterBody(chunk: Buffer, callback: DataCallback): Buffer {
    const part = chunk.subarray(0, this.#left);
    this.#body.push(part);
    this.#left -= part.length;
    if (this.#left === 0) {
      const text = Buffer.concat(this.#body).toString();
      this.#body = [];
      callback(message(text));
    }
    return chunk.subarray(part.length);
  }
}

function message(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("a message that isn't JSON");
  }
}

export interface Connection {
  /**
   * Throws a `Failure` without an answer in time, or for one that is an error.
   * The server is told to give up a question that nobody waits for any longer.
   */
  ask(
    method: string,
    params: object,
    limitMs: number,
    signal: AbortSignal,
  ): Promise<unknown>;
  tell(method: string, params: object): void;
  onNotice(method: string, listener: (params: unknown) => void): void;
  close(): void;
}

/**
 * Talks with a language server. `onBroken` is told what the server does that
 * leaves nothing else to do than to end it. What a server asks the app is
 * refused, since the app offers it nothing.
 */
export function connect(
  name: string,
  { stdin, stdout }: Pick<ChildProcessWithoutNullStreams, "stdin" | "stdout">,
  largestBytes: number,
  onBroken: (what: string) => void,
): Connection {
  const reader = new LimitedReader(stdout, largestBytes);
  reader.onError(({ message }) => onBroken(`sent ${message}`));
  const connection = createMessageConnection(
    reader,
    new StreamMessageWriter(stdin),
  );
  connection.listen();
  /** Waits on after a failed write, since how the server ends says more. */
  const send = (method: string, params: object, token: CancellationToken) =>
    connection.sendRequest(method, params, token).catch((error: unknown) => {
      const isUnsent =
        error instanceof ResponseError &&
        error.code === ErrorCodes.MessageWriteError;
      if (!isUnsent) throw error;
      return new Promise<never>(() => {});
    });
  return {
    ask: async (method, params, limitMs, signal) => {
      const cancel = new CancellationTokenSource();
      const isSlow = (limit: string) =>
        `${name} didn't answer ${method} within ${limit}. Try again; if it happens again, restart the app.`;
      try {
        return await answerWithin(limitMs, isSlow, () =>
          unlessAborted(signal, () =>
            untilCurrent(
              () => send(method, params, cancel.token),
              cancel.token,
            ),
          ),
        );
      } catch (error) {
        if (error instanceof ResponseError) {
          throw new Failure({
            category: "unavailable",
            message: `${name} can't answer ${method}: ${error.message.slice(0, 500)}. Try again; if it happens again, restart the app.`,
          });
        }
        cancel.cancel();
        const isLate = !signal.aborted;
        if (isLate && (stdin.writableNeedDrain || stdin.destroyed)) {
          onBroken("no longer reads what it's sent");
        }
        throw error;
      }
    },
    /** Fails for a server that ended: how it did says more. */
    tell: (method, params) => {
      const send = async () => connection.sendNotification(method, params);
      send().catch(() => {});
    },
    onNotice: (method, listener) => {
      connection.onNotification(method, listener);
    },
    close: () => connection.dispose(),
  };
}

/** Asks again, after a pause, while a change overtakes each answer. */
async function untilCurrent(
  ask: () => Promise<unknown>,
  token: CancellationToken,
): Promise<unknown> {
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      const isOvertaken =
        error instanceof ResponseError && error.code === CONTENT_MODIFIED;
      if (!isOvertaken) throw error;
      await pause(BEFORE_ASKING_AGAIN_MS);
      if (token.isCancellationRequested) throw error;
    }
  }
}

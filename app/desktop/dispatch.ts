import { z } from "zod";
import {
  type Handlers,
  type HostError,
  type Params,
  type Reply,
  type RequestName,
  type Result,
  requests,
} from "../host/contract.ts";
import { Failure } from "./failure.ts";

const schemas: {
  [N in RequestName]: {
    params: z.ZodType<Params<N>>;
    result: z.ZodType<Result<N>>;
  };
} = requests;

export async function dispatch(
  handlers: Handlers,
  name: string,
  params: unknown,
): Promise<Reply<unknown>> {
  if (!isRequestName(name)) {
    return refuse(
      "validation",
      `The app has no request "${name}". Restart the app, so that its window and its program are the same version.`,
    );
  }
  return answer(handlers, name, params);
}

function isRequestName(name: string): name is RequestName {
  return Object.hasOwn(requests, name);
}

async function answer<N extends RequestName>(
  handlers: Handlers,
  name: N,
  params: unknown,
): Promise<Reply<Result<N>>> {
  const asked = schemas[name].params.safeParse(params);
  if (!asked.success) {
    return refuse(
      "validation",
      `${name} can't take these parameters:\n${z.prettifyError(asked.error)}`,
    );
  }
  let result: Result<N>;
  try {
    result = await handlers[name](asked.data);
  } catch (error) {
    return error instanceof Failure
      ? refuse(error.category, error.message)
      : broken(name, String(error));
  }
  const answered = schemas[name].result.safeParse(result);
  return answered.success
    ? { ok: true, value: answered.data }
    : broken(name, z.prettifyError(answered.error));
}

function refuse(
  category: HostError["category"],
  message: string,
): { ok: false; error: HostError } {
  return { ok: false, error: { category, message } };
}

function broken(name: RequestName, reason: string) {
  return refuse(
    "internal",
    `${name} failed: ${reason}\nTry again; if it fails again, restart the app.`,
  );
}

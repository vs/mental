import type { Libraries, Repository } from "../../host/contract.ts";
import { Failure } from "../failure.ts";
import { pythonLibraries } from "./python.ts";

/** What can't be read in the repository is a problem, never an error. */
export async function librariesOf({
  languages,
  path,
}: Repository): Promise<Libraries> {
  if (!languages.includes("python")) return { found: [], problem: null };
  try {
    return await pythonLibraries(path);
  } catch (error) {
    if (!(error instanceof Failure)) throw error;
    return { found: [], problem: { message: error.message, command: null } };
  }
}

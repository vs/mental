import { isAbsolute } from "node:path";
import { filePath } from "../../host/contract.ts";

/** A path in a file, or in what a program prints. */
export const absolutePath = filePath.refine(isAbsolute, "Expected a full path");

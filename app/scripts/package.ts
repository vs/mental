import { join } from "node:path";
import { packageApp } from "./mac-package.ts";

try {
  console.log(`Made ${await packageApp(join(import.meta.dirname, ".."))}`);
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}

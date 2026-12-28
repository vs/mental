import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const LIMIT_MS = 60 * 1000;
const LICENSE = /^(licen[cs]e|copying)/i;
const NOTICE = /notice/i;
/** What stands between two notices. */
export const RULE = `\n${"-".repeat(80)}\n\n`;

/** Something that the package ships, and the folder with its license. */
export interface Shipped {
  name: string;
  version: string;
  folder: string;
}

const licensesText = z.record(
  z.string(),
  z.array(
    z.object({
      name: z.string(),
      versions: z.array(z.string()),
      paths: z.array(z.string()),
    }),
  ),
);

/** The packages that the app's own code may hold, those they need included. */
export function bundledPackages(app: string): Shipped[] {
  const printed = execFileSync(
    "pnpm",
    ["licenses", "list", "--prod", "--json"],
    { cwd: app, encoding: "utf8", timeout: LIMIT_MS },
  );
  return Object.values(licensesText.parse(JSON.parse(printed)))
    .flat()
    .flatMap(({ name, versions, paths }) =>
      versions.map((version, index) => ({
        name,
        version,
        folder: z.string().parse(paths[index]),
      })),
    )
    .toSorted((one, other) => (one.name < other.name ? -1 : 1));
}

/** The text of each one's license, and of the notices that come with it. */
export function noticesOf(shipped: Shipped[]): string {
  return shipped.map(noticeOf).join(RULE);
}

function noticeOf({ name, version, folder }: Shipped): string {
  const files = readdirSync(folder).toSorted();
  const read = (file: string) =>
    readFileSync(join(folder, file), "utf8").trim();
  if (!files.some((file) => LICENSE.test(file) && read(file))) {
    throw new Error(
      `${name} ${version} has no license text in ${folder}. Ask its authors for one, or use another package`,
    );
  }
  const texts = files
    .filter((file) => LICENSE.test(file) || NOTICE.test(file))
    .map((file) => `${read(file)}\n`);
  return [`${name} ${version}\n`, ...texts].join("\n");
}

import { expect } from "vitest";
import { type Locator, page } from "vitest/browser";
import type { HostError } from "../../host/contract.ts";
import { type LiveAnswers, services } from "./recorded-host.ts";
import { workspaceList } from "./workspace-list.ts";

const refused: HostError = { category: "validation", message: "No such list." };
const unread: HostError = { category: "unavailable", message: "No access." };

const alert = page.getByRole("alert");
const again = page.getByRole("button", { name: "Try again", exact: true });

/** The list can be read on the third try only. */
export function listUnreadTwice(): Pick<LiveAnswers, "workspace.list"> {
  const replies = [
    { ok: false, error: refused } as const,
    { ok: false, error: unread } as const,
  ];
  return {
    "workspace.list": () => replies.shift() ?? workspaceList([services]),
  };
}

/** Tries again until the list is read, and `focused` then has the focus. */
export async function expectReadAgain(focused: Locator): Promise<void> {
  await again.click();
  await expect.element(page.getByText(unread.message)).toBeVisible();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
  await expect.element(again).toHaveFocus();
  await again.click();
  await expect.element(focused).toHaveFocus();
  await expect.element(page.getByText(unread.message)).not.toBeInTheDocument();
  await expect.element(again).not.toBeInTheDocument();
}

export async function expectListRefused(): Promise<void> {
  await expect.element(alert).toMatchTextContent(refused.message);
}

export const breakOff = () => Promise.reject(new Error("no answer"));

/** Each press of a control asks `breakOff`, also after the first one. */
export async function expectUsable(
  control: Locator,
  asked: unknown[],
): Promise<void> {
  for (const times of [1, 2]) {
    await control.click();
    await expect.element(alert).toMatchTextContent("no answer");
    await expect
      .poll(() => document.querySelector("[aria-busy='true']"))
      .toBeNull();
    expect(asked).toHaveLength(times);
  }
}

export const unreadable = [
  { ...refused, message: "Can't read /data/broken.json." },
];

/** The list holds `services` and a problem; `beside` shows the former. */
export async function expectReportedBeside(beside: Locator): Promise<void> {
  await expect.element(alert).toMatchTextContent("/data/broken.json.");
  await expect.element(beside).toMatchTextContent("shared");
}

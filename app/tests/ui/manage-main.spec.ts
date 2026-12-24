import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { recorded, recordedHost } from "../support/recorded-host.ts";

test("the page shows Manage Workspaces over the window's host", async () => {
  window.host = recordedHost(recorded);
  await import("../../ui/manage-main.tsx");
  await expect
    .element(page.getByRole("list", { name: "Workspaces" }))
    .toMatchTextContent("Services");
});

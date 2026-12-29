import { expect, test } from "vitest";
import { page } from "vitest/browser";
import { recorded, recordedHost } from "../support/recorded-host.ts";

test("the page shows the app over the window's host", async () => {
  window.host = recordedHost(recorded);
  await import("../../ui/main.tsx");
  await expect
    .element(page.getByRole("list", { name: "Repositories" }))
    .toMatchTextContent("shared");
});

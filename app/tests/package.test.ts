import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { packageApp } from "../scripts/mac-package.ts";

vi.mock("../scripts/mac-package.ts", () => ({ packageApp: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.spyOn(console, "error").mockReturnValue();
  vi.spyOn(console, "log").mockReturnValue();
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

test("the command says where the package is", async () => {
  vi.mocked(packageApp).mockResolvedValue("/app/dist/Mental.app");
  await import("../scripts/package.ts");
  expect(console.log).toHaveBeenCalledWith("Made /app/dist/Mental.app");
  expect(process.exitCode).toBeUndefined();
});

test("a failure is told, and the command fails", async () => {
  vi.mocked(packageApp).mockRejectedValue(new Error("Can't sign the app"));
  await import("../scripts/package.ts");
  expect(console.error).toHaveBeenCalledWith("Can't sign the app");
  expect(process.exitCode).toBe(1);
});

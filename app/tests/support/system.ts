import { onTestFinished, vi } from "vitest";

/** Has the page run on this system, by its `navigator.platform`, until the test ends. */
export function onSystem(platform: string): void {
  const system = vi.spyOn(navigator, "platform", "get");
  onTestFinished(() => system.mockRestore());
  system.mockReturnValue(platform);
}

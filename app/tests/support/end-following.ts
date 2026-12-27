import { afterAll } from "vitest";

// A process that macOS holds would keep the test's worker from ending. It is
// imported late, after the mocks of the test file.
afterAll(async () => {
  const { endFollowing } = await import("../../desktop/files/follow.ts");
  endFollowing();
});

import { vi } from "vitest";

/**
 * Makes a change again until it is told of: while other programs write a lot,
 * macOS reports some changes minutes late or never.
 */
export async function untilTold(
  change: () => Promise<unknown>,
  told: (limit: { timeout: number }) => Promise<unknown>,
): Promise<void> {
  await vi.waitFor(
    async () => {
      await change();
      await told({ timeout: 1_000 });
    },
    { timeout: 20_000 },
  );
}

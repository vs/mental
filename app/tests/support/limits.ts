/**
 * How long a test may take in a file whose tests use the disk, start programs
 * or watch folders for real, and any hook of the desktop part's tests. Each
 * start and each wait for macOS takes some 20 ms, and seconds while other
 * programs keep the machine busy.
 */
export const REAL_SYSTEM_MS = 60_000;

/** How long a wait inside such a test may take. */
export const SYSTEM_WAIT = { timeout: 20_000 };

/** How long a test of the UI waits for the page to change. */
export const PAGE_WAIT = { timeout: 10_000 };

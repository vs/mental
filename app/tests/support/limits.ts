/**
 * How long a test may take in a file whose tests use the disk, start programs
 * or watch folders for real, and any hook of the desktop part's tests. Each
 * start and each wait for macOS takes some 20 ms, and seconds while other
 * programs keep the machine busy.
 */
export const REAL_SYSTEM_MS = 60_000;

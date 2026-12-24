/**
 * How long a test may take that starts programs or watches folders for real.
 * Each start and each wait for macOS takes some 20 ms, and seconds while other
 * programs keep the machine busy.
 */
export const REAL_SYSTEM_MS = 60_000;

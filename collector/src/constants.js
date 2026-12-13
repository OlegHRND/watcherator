export const VERSION = '0.1.0';
// Replaced with the real workers.dev URL in Task 22.
export const DEFAULT_ENDPOINT = 'https://watcherator.watcherator-server.workers.dev';
export const KEEP_MS = 8 * 24 * 60 * 60 * 1000;
export const MIN_OUTPUT_TOKENS = 1000;
export const RESET_TOLERANCE_S = 300;
// Use the collector cannot see (claude.ai, the apps, other PCs) also moves the limit. A sample is dropped
// when visible use paused this long inside it, or when it holds far fewer tokens than this install's usual.
export const MAX_IDLE_MS = 15 * 60 * 1000;
export const LOW_SAMPLE_RATIO = 0.5;
export const HISTORY_SIZE = 20;
export const MIN_HISTORY = 5;

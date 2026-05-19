// UI display constants
export const LOG_OUTPUT_MAX_LINES = 10;

// Time intervals (milliseconds)
export const RELATIVE_TIME_UPDATE_INTERVAL_MS = 10000; // 10 seconds

// Device connection timeout (milliseconds)
// Set to 8 minutes: the heartbeat thread retries every 10s on failure so
// the device reappears in the UI quickly once the network recovers, but we
// want tolerance for slow / intermittent hotspots that may drop for several
// minutes at a time without the device showing as permanently offline.
export const DEVICE_CONNECTION_TIMEOUT_MS = 8 * 60 * 1000; // 8 minutes

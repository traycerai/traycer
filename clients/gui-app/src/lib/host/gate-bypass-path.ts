/**
 * Settings can repair a stuck startup through the CLI and service manager
 * without a running host. The readiness gate and window narrator must
 * bypass the same routes so their recovery actions can open Settings.
 */
export const GATE_BYPASS_PATH_PREFIX = "/settings";

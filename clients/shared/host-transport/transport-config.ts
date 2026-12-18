/**
 * Single source of truth for the per-connection WebSocket dial timeout, shared
 * by the unary (`WsRpcClient`) and streaming (`WsStreamClient`) transports
 * across the CLI and the GUI.
 *
 * 10 s (was 5 s, duplicated in five call sites) is deliberately generous: the
 * common cause of a dial timeout is a host that is briefly not yet accepting
 * connections - a cold spawn right after an upgrade, a busy event loop, or a
 * socket frozen across a device sleep. Pairing the longer ceiling with the
 * bounded transport-retry wrapper (`createRetryingMessenger`) absorbs those
 * blips without hanging a user gesture: an unreachable host still surfaces a
 * transport failure within one backoff budget. The clock starts when the dial
 * gate grants a slot (`ws-dial-gate.ts`): time in its queue is not counted.
 */
export const DEFAULT_DIAL_TIMEOUT_MS = 10_000;

/**
 * The rest of one stream connection's timings, beside the dial timeout for the
 * same reason: main's `browser.sessions` transport and the renderer's durable
 * one must behave identically on the wire, and they used to hold five copied
 * literals each. A drift here is a stream that pings on a different cadence
 * from the one the host closes on.
 */
export const DEFAULT_OPEN_ACK_TIMEOUT_MS = 10_000;
export const DEFAULT_PING_INTERVAL_MS = 25_000;
export const DEFAULT_PONG_TIMEOUT_MS = 60_000;
export const DEFAULT_INITIAL_BACKOFF_MS = 1_000;
export const DEFAULT_MAX_BACKOFF_MS = 30_000;

const RESPONSE_TIMEOUT_PREFIX = "WebSocket frame timed out after ";

/** The transport's text for a request whose response did not arrive inside its budget. */
export function responseTimeoutMessage(timeoutMs: number): string {
  return `${RESPONSE_TIMEOUT_PREFIX}${timeoutMs}ms`;
}

/**
 * Whether a transport failure is a response timeout. Read from the text
 * because the failure is copied, class and message only, on its way out.
 */
export function isResponseTimeoutMessage(message: string): boolean {
  return message.startsWith(RESPONSE_TIMEOUT_PREFIX);
}

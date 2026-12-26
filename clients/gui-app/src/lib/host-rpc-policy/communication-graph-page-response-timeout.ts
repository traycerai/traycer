/**
 * How long the GUI waits for one page of a task's message history
 * (`host.communicationGraph.readPage`, `environment.communicationGraph.readPage`).
 *
 * The page is ONE response, with no partial frame to reset a timer with, so
 * the wait covers both of its parts:
 *
 * - The peer's own cloud read, which it gives up to 30 s: all of the
 *   transport's default unary budget.
 * - The transfer. A page is never cut below its first row, so the largest is
 *   one message of 16 MiB, about 97 MiB if every character needs a JSON
 *   escape. That takes about 136 s at 6 Mbps, the slowest link the remote
 *   transport is sized for (`FINE_INITIAL_BULK_SEND_CREDITS`).
 *
 * Four minutes covers their 166 s, and is what `epic.readChatFile` gives a
 * body of that size. A 4 MiB page, the most a read may ask for, arrives in
 * time at 20 KB/s. A failed read or a lost connection ends the wait at once.
 *
 * MUST equal the `joinResponseTimeoutMs` declared for both in
 * `host-method-policy-table.ts`; the host client refuses any other value. A
 * leaf module so the table and the caller share one literal without a cycle.
 */
export const COMMUNICATION_GRAPH_PAGE_RESPONSE_TIMEOUT_MS = 240_000;

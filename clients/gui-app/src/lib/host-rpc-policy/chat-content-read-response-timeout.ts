/**
 * How long the GUI waits for a chat's text (`epic.chatReplicaRead`) or one of
 * its images (`epic.readChatAttachment`).
 *
 * The computer may first have to download the task's whole old room for it,
 * tens of megabytes, and goes on for as long as bytes arrive. Giving up sooner
 * ends that download, and the next try starts it over. An hour is how long the
 * room's token lives; a lost connection ends the wait at once.
 *
 * MUST equal the `joinResponseTimeoutMs` declared for both methods in
 * `host-method-policy-table.ts`; the host client refuses any other value.
 */
export const CHAT_CONTENT_READ_RESPONSE_TIMEOUT_MS = 60 * 60_000;

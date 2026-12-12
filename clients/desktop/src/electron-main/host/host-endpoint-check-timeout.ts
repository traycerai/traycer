/**
 * How long one probe of the published host endpoint waits for an answer, for
 * every Desktop check of that endpoint: the lifecycle's reachability probe, a
 * controller status read and the status broadcast's change check. A leaf
 * module so a reader of the budget loads nothing else.
 */
export const HOST_ENDPOINT_CHECK_TIMEOUT_MS = 750;

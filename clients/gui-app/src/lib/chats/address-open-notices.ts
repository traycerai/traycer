/** The notice for a click whose agent changed since the chip was drawn, or collides. */
export const AGENT_NOT_IDENTIFIED_NOTICE = "This agent could not be identified";

/** The notice for a click that could not be checked: nothing is known to have changed. */
export const AGENT_NOT_CHECKED_NOTICE = "Couldn't check this agent";

/** One toast for a checked placement and any simultaneous forfeit of its token. */
export function chatOpenRefusalNoticeId(token: string): string {
  return `address-open-refused:${token}`;
}

/**
 * System notices use a reserved sender identity.
 *
 * This is a RESERVED id, and the reservation is enforced by the host: the
 * agent-creation paths that accept a caller-supplied id reject it before
 * persistence. That enforcement is load-bearing rather than cosmetic - the
 * persisted sender envelope is agent-shaped (there is no `system` variant in
 * `userMessageSenderSchema`), so this id IS the system provenance. If a real
 * agent could be named this, every system notice the platform sends would be
 * forgeable.
 */
export const TRAYCER_SYSTEM_SENDER_AGENT_ID = "traycer:system";

export function isReservedAgentId(id: string): boolean {
  return id === TRAYCER_SYSTEM_SENDER_AGENT_ID;
}

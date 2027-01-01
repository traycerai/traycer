import type { PersonalTakeover } from "@traycer-clients/shared/auth/personal-takeover";
import { bearerFingerprint } from "./bearer-fingerprint";

export interface PendingTakeover {
  readonly scope: PersonalTakeover;
  readonly intentId: string;
}
// A device poll can complete before the renderer cancels or fails to save.
// Only its own window can finish the same sign-in.
const pending = new WeakMap<
  object,
  PendingTakeover & { fingerprint: string }
>();
export function rememberTakeover(
  sender: object,
  approval: PendingTakeover | null,
  token: string,
): void {
  if (!approval) pending.delete(sender);
  else
    pending.set(sender, { ...approval, fingerprint: bearerFingerprint(token) });
}
export function takeApproval(
  event: unknown,
  token: string,
): PendingTakeover | null {
  if (
    !event ||
    typeof event !== "object" ||
    !("sender" in event) ||
    !event.sender ||
    typeof event.sender !== "object"
  )
    return null;
  const value = pending.get(event.sender);
  if (!value || value.fingerprint !== bearerFingerprint(token)) return null;
  pending.delete(event.sender);
  return value;
}

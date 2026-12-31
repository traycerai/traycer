/**
 * Generate one id per committed restart so separate actions cannot share
 * a shutdown claim. Reuse it on retry to adopt the claim after a lost ack.
 *
 * `crypto.randomUUID` is available in every shell this renderer runs in
 * (Electron, modern browsers, and jsdom under Node 19+). The fallback exists
 * only so an exotic host cannot make the restart button throw — uniqueness
 * within one window is all this id needs, since the host scopes claims per
 * process.
 */
export function newTransitionId(): string {
  const cryptoApi = globalThis.crypto as Crypto | undefined;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `restart-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

import { useAuthStore } from "@/stores/auth/auth-store";

/**
 * Browser canvas persistence is account-scoped and hydrates after auth resolves.
 * The initial anonymous store is not evidence that saved task tabs are absent.
 */
let hydrated = false;
/** Whose saved tabs the stores hold; `null` for a signed-out window. */
let hydratedUserId: string | null = null;
let resolveHydration: (() => void) | null = null;
const listeners = new Set<() => void>();
export const browserCanvasHydration = new Promise<void>((resolve) => {
  resolveHydration = resolve;
});
export function isBrowserCanvasHydrated(): boolean {
  return hydrated;
}
export function subscribeBrowserCanvasHydration(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function signedInUserId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

/**
 * Resolves once the signed-in person's saved tabs are in the stores, now or
 * after a hydration. A sign-in reaches the routes before it starts that
 * hydration, while the stores are still ready for whoever was there before.
 */
export function whenBrowserCanvasHydrated(): Promise<void> {
  const userId = signedInUserId();
  const settled = (): boolean =>
    hydrated && (hydratedUserId === userId || signedInUserId() !== userId);
  if (settled()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = subscribeBrowserCanvasHydration(() => {
      if (!settled()) return;
      unsubscribe();
      resolve();
    });
  });
}
export function markBrowserCanvasHydrated(userId: string | null): void {
  if (hydrated) return;
  hydratedUserId = userId;
  hydrated = true;
  resolveHydration?.();
  resolveHydration = null;
  for (const listener of listeners) listener();
}

export function markBrowserCanvasHydrating(): void {
  if (!hydrated) return;
  hydrated = false;
  for (const listener of listeners) listener();
}

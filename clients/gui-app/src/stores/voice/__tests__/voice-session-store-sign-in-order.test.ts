import { afterEach, describe, expect, it, vi } from "vitest";
import type { useAuthStore as AuthStoreHook } from "@/stores/auth/auth-store";

/**
 * The call's sign-in marker moves exactly once per confirmed transition of
 * the auth store, whichever auth-store listener reaches `bringSignInCurrent`
 * first: the voice store's own import-time listener, or another one (the call
 * controller's, through the auth service) that calls it ahead of it. The
 * order is the order the listeners were subscribed in, so each case loads a
 * fresh module graph and subscribes the probe before or after the voice
 * store's import.
 */
async function loadGraph(probeFirst: boolean) {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  let bring: (() => void) | null = null;
  if (probeFirst) useAuthStore.subscribe(() => bring?.());
  const voice = await import("@/stores/voice/voice-session-store");
  bring = voice.bringSignInCurrent;
  let authWrites = 0;
  useAuthStore.subscribe(() => {
    authWrites += 1;
  });
  return { useAuthStore, voice, authWrites: () => authWrites };
}

function setAuth(store: typeof AuthStoreHook, userId: string): void {
  store.setState({
    status: "signed-in",
    signedOutCause: null,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

afterEach(() => {
  vi.resetModules();
});

describe.each([
  { order: "the voice store's listener first", probeFirst: false },
  { order: "another auth-store listener first", probeFirst: true },
])("the sign-in marker with $order", ({ probeFirst }) => {
  it("moves exactly once for a switch of account, and once for a confirmed sign-out", async () => {
    const { useAuthStore, voice } = await loadGraph(probeFirst);
    const marker = (): number => voice.useVoiceSessionStore.getState().signIn;
    setAuth(useAuthStore, "user-alice");
    const start = marker();

    setAuth(useAuthStore, "user-bob");
    expect(marker()).toBe(start + 1);

    useAuthStore.getState().setSignedOut();
    expect(marker()).toBe(start + 2);
  });

  it("does not move again when it is brought current more than once for the same state", async () => {
    const { useAuthStore, voice } = await loadGraph(probeFirst);
    setAuth(useAuthStore, "user-alice");
    setAuth(useAuthStore, "user-bob");
    const moved = voice.useVoiceSessionStore.getState().signIn;

    voice.bringSignInCurrent();
    voice.bringSignInCurrent();

    expect(voice.useVoiceSessionStore.getState().signIn).toBe(moved);
  });

  it("writes only the voice store while it moves", async () => {
    const { useAuthStore, voice, authWrites } = await loadGraph(probeFirst);
    setAuth(useAuthStore, "user-alice");
    const before = authWrites();

    setAuth(useAuthStore, "user-bob");
    voice.bringSignInCurrent();

    expect(authWrites() - before).toBe(1);
  });
});

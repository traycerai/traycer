import { afterEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useVoiceSessionStore } from "../voice-session-store";

function setAuth(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    signedOutCause: null,
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

function marker(): number {
  return useVoiceSessionStore.getState().signIn;
}

afterEach(() => {
  useAuthStore.getState().setSignedOut();
});

describe("the voice store's own listener on the auth store", () => {
  it("moves the sign-in once for a switch of account and once for a confirmed sign-out", () => {
    setAuth("user-alice");
    const start = marker();

    setAuth("user-bob");
    expect(marker()).toBe(start + 1);

    useAuthStore.getState().setSignedOut();
    expect(marker()).toBe(start + 2);
  });

  it("does not move it for a write that changes nothing about who is signed in", () => {
    setAuth("user-alice");
    const start = marker();

    setAuth("user-alice");
    useAuthStore.setState({ status: "unverified" });

    expect(marker()).toBe(start);
  });

  it("writes only the voice store while it moves", () => {
    setAuth("user-alice");
    let authWrites = 0;
    const unsubscribe = useAuthStore.subscribe(() => {
      authWrites += 1;
    });

    setAuth("user-bob");
    unsubscribe();

    expect(authWrites).toBe(1);
  });
});

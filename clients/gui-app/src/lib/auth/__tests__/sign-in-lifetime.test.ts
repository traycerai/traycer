import "../../../../__tests__/test-browser-apis";
import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  authLifetime,
  signInLifetimeKey,
  verifiedSessionKey,
  type AuthLifetime,
} from "@/lib/auth/sign-in-lifetime";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamPageSignedIn,
  TEAM_TEST_VIEWER,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { accountsOn } from "./sign-in-accounts-test-support";

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
});

async function signedInWindow() {
  const harness = mountSignedInTeamPage(poolSource("admin"), {});
  await teamPageSignedIn();
  const accounts = accountsOn(harness);
  await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "1");
  return { auth: harness.auth, accounts };
}

function loseVerdictAndRegainIt(): void {
  act(() => {
    useAuthStore.setState({ status: "unverified" });
  });
  act(() => {
    useAuthStore.setState({ status: "signed-in" });
  });
}

function begun(lifetime: AuthLifetime): AuthLifetime {
  expect(lifetime.signIn).not.toBeNull();
  expect(lifetime.ended).toBe(false);
  return lifetime;
}

describe("authLifetime", () => {
  it("is not ended by a token refresh of the same session", async () => {
    const { auth, accounts } = await signedInWindow();
    const lifetime = begun(authLifetime(auth, null));

    await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "2");

    expect(lifetime.ended).toBe(false);
    expect(signInLifetimeKey(auth)).toBe(lifetime.signIn);
    lifetime.dispose();
  });

  it("is ended by the same account signing out and in again", async () => {
    const { auth, accounts } = await signedInWindow();
    const lifetime = begun(authLifetime(auth, null));

    await accounts.signOut();
    await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "1");

    expect(lifetime.ended).toBe(true);
  });

  it("is ended by the same account signing in with a new session family", async () => {
    const { auth, accounts } = await signedInWindow();
    const lifetime = begun(authLifetime(auth, null));

    await accounts.signInAs(TEAM_TEST_VIEWER, "family-b", "1");

    expect(lifetime.ended).toBe(true);
  });

  it("is ended by A to B to A, and the key afterwards differs from the start", async () => {
    const { auth, accounts } = await signedInWindow();
    const lifetime = begun(authLifetime(auth, null));

    await act(async () => {
      await accounts.signInAs("account-b", "family-b", "1");
      await accounts.signInAs(TEAM_TEST_VIEWER, "family-c", "1");
    });

    expect(lifetime.ended).toBe(true);
    expect(signInLifetimeKey(auth)).not.toBe(lifetime.signIn);
  });

  it("is ended by losing the cloud verdict and regaining it", async () => {
    const { auth } = await signedInWindow();
    const lifetime = begun(authLifetime(auth, null));

    loseVerdictAndRegainIt();

    expect(lifetime.ended).toBe(true);
  });

  it("is ended from the start when begun signed out or unverified, and stays ended", async () => {
    const { auth, accounts } = await signedInWindow();
    await accounts.signOut();
    const signedOut = authLifetime(auth, null);
    expect(signedOut.signIn).toBeNull();
    expect(signedOut.ended).toBe(true);

    await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "1");
    expect(signedOut.ended).toBe(true);

    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    const unverified = authLifetime(auth, null);
    expect(unverified.ended).toBe(true);
    act(() => {
      useAuthStore.setState({ status: "signed-in" });
    });
    expect(unverified.ended).toBe(true);
  });

  it("stops following on dispose: a later change throws nothing, and ended re-checks on read", async () => {
    const { auth, accounts } = await signedInWindow();
    const lifetime = begun(authLifetime(auth, null));

    lifetime.dispose();
    await accounts.signInAs("account-b", "family-b", "1");

    expect(lifetime.ended).toBe(true);
  });

  describe("onEnd", () => {
    it("is called once, inside the transition, by A to B to A", async () => {
      const { auth, accounts } = await signedInWindow();
      const onEnd = vi.fn();
      const lifetime = authLifetime(auth, onEnd);

      await act(async () => {
        await accounts.signInAs("account-b", "family-b", "1");
        expect(onEnd).toHaveBeenCalledTimes(1);
        await accounts.signInAs(TEAM_TEST_VIEWER, "family-c", "1");
      });

      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(lifetime.ended).toBe(true);
      expect(onEnd).toHaveBeenCalledTimes(1);
    });

    it("is called once by losing the cloud verdict and regaining it", async () => {
      const { auth } = await signedInWindow();
      const onEnd = vi.fn();
      authLifetime(auth, onEnd);

      act(() => {
        useAuthStore.setState({ status: "unverified" });
        expect(onEnd).toHaveBeenCalledTimes(1);
        useAuthStore.setState({ status: "signed-in" });
      });

      expect(onEnd).toHaveBeenCalledTimes(1);
    });

    it("is called before authLifetime returns when begun signed out, and once", async () => {
      const { auth, accounts } = await signedInWindow();
      await accounts.signOut();
      let calls = 0;

      const lifetime = authLifetime(auth, () => {
        calls += 1;
      });

      expect(calls).toBe(1);
      expect(lifetime.ended).toBe(true);
      expect(calls).toBe(1);
    });

    it("is not called by a token refresh of the same session", async () => {
      const { auth, accounts } = await signedInWindow();
      const onEnd = vi.fn();
      const lifetime = authLifetime(auth, onEnd);

      await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "2");

      expect(lifetime.ended).toBe(false);
      expect(onEnd).not.toHaveBeenCalled();
      lifetime.dispose();
    });

    it("is never called after dispose, even when a later read of ended latches", async () => {
      const { auth, accounts } = await signedInWindow();
      const onEnd = vi.fn();
      const lifetime = authLifetime(auth, onEnd);

      lifetime.dispose();
      await accounts.signInAs("account-b", "family-b", "1");

      expect(lifetime.ended).toBe(true);
      expect(onEnd).not.toHaveBeenCalled();
    });
  });

  describe("verifiedSessionKey", () => {
    it("changes across verified, lost and verified again within one act", async () => {
      const { auth } = await signedInWindow();
      const before = verifiedSessionKey(auth);
      expect(before).not.toBeNull();

      loseVerdictAndRegainIt();

      const after = verifiedSessionKey(auth);
      expect(after).not.toBeNull();
      expect(after).not.toBe(before);
    });

    it("stays the same across a token refresh of the same session", async () => {
      const { auth, accounts } = await signedInWindow();
      const before = verifiedSessionKey(auth);

      await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "2");

      expect(verifiedSessionKey(auth)).toBe(before);
    });

    it("is null while unverified and while signed out", async () => {
      const { auth, accounts } = await signedInWindow();

      act(() => {
        useAuthStore.setState({ status: "unverified" });
      });
      expect(verifiedSessionKey(auth)).toBeNull();
      act(() => {
        useAuthStore.setState({ status: "signed-in" });
      });
      await accounts.signOut();

      expect(verifiedSessionKey(auth)).toBeNull();
    });
  });
});

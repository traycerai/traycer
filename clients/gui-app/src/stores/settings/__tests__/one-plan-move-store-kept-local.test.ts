import { afterEach, describe, expect, it } from "vitest";
import { releaseRetiredAccountLocally } from "@/providers/account-preference-edge";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  forgetKeptLocal,
  useOnePlanMoveStore,
} from "@/stores/settings/one-plan-move-store";

function signInAs(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.com` },
    contextMetadata: { userId, username: userId },
  });
}

function keepFor(userId: string, hostIds: readonly string[]): void {
  signInAs(userId);
  for (const hostId of hostIds)
    useOnePlanMoveStore.getState().keepLocal(hostId);
}

afterEach(() => {
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useAuthStore.getState().setSignedOutUnclassified();
});

describe("Keep-local answers and an account's retirement", () => {
  it("drops the retired account's answers and keeps every other account's", () => {
    keepFor("user-a", ["host-1"]);
    keepFor("user-b", ["host-2", "host-3"]);

    forgetKeptLocal("user-a");

    expect(useOnePlanMoveStore.getState().keptLocalByAccount).toEqual({
      "user-b": ["host-2", "host-3"],
    });
    expect([...useOnePlanMoveStore.getState().keptLocalHostIds]).toEqual([
      "host-2",
      "host-3",
    ]);
  });

  it("empties the shown set when the account still signed in is the one retired", () => {
    keepFor("user-a", ["host-1"]);

    forgetKeptLocal("user-a");

    expect(useOnePlanMoveStore.getState().keptLocalByAccount).toEqual({});
    expect(useOnePlanMoveStore.getState().keptLocalHostIds.size).toBe(0);
  });

  it("is the part of a named retirement that reaches the stored answers, for an account that is not the one shown", () => {
    keepFor("user-a", ["host-1"]);
    keepFor("user-b", ["host-2"]);

    releaseRetiredAccountLocally({ accountId: "user-a", legacyEmail: null });

    expect(useOnePlanMoveStore.getState().keptLocalByAccount).toEqual({
      "user-b": ["host-2"],
    });
  });

  it("keeps the answers when the account is only switched away from", () => {
    keepFor("user-a", ["host-1"]);

    signInAs("user-b");

    expect(useOnePlanMoveStore.getState().keptLocalByAccount).toEqual({
      "user-a": ["host-1"],
    });
    expect(useOnePlanMoveStore.getState().keptLocalHostIds.size).toBe(0);
  });
});

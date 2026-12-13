import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import {
  DesktopAuthSession,
  type VerifiedDesktopAuthSessionSnapshot,
} from "../../auth/desktop-auth-session";
import { bindWindowsAccount } from "../desktop-account-retirement";

const SIGNED_OUT: VerifiedDesktopAuthSessionSnapshot = {
  status: "signed-out",
  token: null,
  profile: null,
  credentialVersion: 0,
  verified: false,
};

/** A session whose snapshot the test sets and announces directly. */
class DrivenSession extends DesktopAuthSession {
  private readonly changes = new EventEmitter();
  private current = SIGNED_OUT;

  override get(): VerifiedDesktopAuthSessionSnapshot {
    return this.current;
  }

  override on(
    _event: "change",
    listener: (snapshot: VerifiedDesktopAuthSessionSnapshot) => void,
  ): void {
    this.changes.on("change", listener);
  }

  override off(
    _event: "change",
    listener: (snapshot: VerifiedDesktopAuthSessionSnapshot) => void,
  ): void {
    this.changes.off("change", listener);
  }

  announce(snapshot: VerifiedDesktopAuthSessionSnapshot): void {
    this.current = snapshot;
    this.changes.emit("change", snapshot);
  }
}

function signedIn(userId: string): VerifiedDesktopAuthSessionSnapshot {
  return {
    status: "signed-in",
    token: `token-${userId}`,
    profile: { userId, userName: "n", email: "e" },
    credentialVersion: 1,
    verified: true,
  };
}

describe("bindWindowsAccount", () => {
  it("serves the windows the person the session holds, ignoring the launch's signed-out and a sign-in in progress", () => {
    const session = new DrivenSession();
    const switched: Array<string | null> = [];
    let held = false;
    const stop = bindWindowsAccount(
      {
        switchAccount: (accountId) => switched.push(accountId),
        holdTabsUntilAccount: () => {
          held = true;
        },
      },
      session,
    );
    expect(held).toBe(true);
    expect(switched).toEqual([]);

    session.announce({ ...SIGNED_OUT, status: "signing-in" });
    expect(switched).toEqual([]);

    session.announce(signedIn("user-a"));
    expect(switched).toEqual(["user-a"]);

    session.announce({ ...SIGNED_OUT, status: "signing-in" });
    expect(switched).toEqual(["user-a"]);

    session.announce(SIGNED_OUT);
    expect(switched).toEqual(["user-a", null]);

    stop();
    session.announce(signedIn("user-b"));
    expect(switched).toEqual(["user-a", null]);
  });
});

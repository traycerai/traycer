import { CredentialLeaseReleasedError } from "@traycer/protocol/auth/request-context";
import { describe, expect, it } from "vitest";
import { mainSignInBearer } from "../main-sign-in-bearer";

/** Transports share a relay session only while they present the same object. */

function accessToken(familyId: string, serial: number): string {
  const payload = Buffer.from(JSON.stringify({ familyId, serial })).toString(
    "base64url",
  );
  return `header.${payload}.signature`;
}

function signedIn(userId: string, familyId: string) {
  const main: {
    signIn: { readonly token: string; readonly userId: string } | null;
  } = { signIn: { token: accessToken(familyId, 1), userId } };
  const bearer = mainSignInBearer(() => main.signIn);
  const first = bearer();
  if (first === null) throw new Error("a sign-in has a source");
  return { main, bearer, first };
}

describe("mainSignInBearer", () => {
  it("keeps one source through a token refresh and gives the new token", () => {
    const { main, bearer, first } = signedIn("user-1", "login-1");
    const refreshed = accessToken("login-1", 2);

    main.signIn = { token: refreshed, userId: "user-1" };

    expect(bearer()).toBe(first);
    expect(first.getBearerToken()).toBe(refreshed);
  });

  it("gives no token while nobody is verified, and the same source after", () => {
    const { main, bearer, first } = signedIn("user-1", "login-1");
    const verified = main.signIn;

    main.signIn = null;
    expect(bearer()).toBeNull();
    expect(() => first.getBearerToken()).toThrow(CredentialLeaseReleasedError);

    main.signIn = verified;
    expect(bearer()).toBe(first);
    expect(first.getBearerToken()).toBe(verified?.token);
  });

  it.each([
    ["another account", "user-2", "login-1"],
    ["a new sign-in of the same account", "user-1", "login-2"],
  ])("gives %s its own source and ends the one before", (_, userId, family) => {
    const { main, bearer, first } = signedIn("user-1", "login-1");
    const next = { token: accessToken(family, 2), userId };

    main.signIn = next;
    const second = bearer();

    expect(second).not.toBe(first);
    expect(second?.identity.userId).toBe(userId);
    expect(second?.getBearerToken()).toBe(next.token);
    expect(() => first.getBearerToken()).toThrow(CredentialLeaseReleasedError);
  });
});

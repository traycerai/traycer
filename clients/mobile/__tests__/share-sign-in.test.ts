import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShareSignIn } from "../src/share/share-sign-in";
import { SHARED_CREDENTIALS_KEY } from "../src/share/shared-items";
import {
  AUTHN_BASE_URL,
  FakeRefresh,
  ME,
  MY_SIGN_IN,
  MemoryShareItems,
  NO_TRACY_SETTINGS,
  credentials,
  signedInItems,
} from "./share-test-support";

let authn = new FakeRefresh();

function stored(items: MemoryShareItems): unknown {
  const raw = items.values.get(SHARED_CREDENTIALS_KEY);
  return raw === undefined ? null : JSON.parse(raw);
}

function opened(items: MemoryShareItems): Promise<ShareSignIn> {
  return ShareSignIn.open(items, AUTHN_BASE_URL);
}

beforeEach(() => {
  authn = new FakeRefresh();
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit | undefined) =>
      authn.fetch(input, init),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the share sheet's sign-in", () => {
  it("does not open while signed out", async () => {
    await expect(opened(new MemoryShareItems())).rejects.toMatchObject({
      code: "sign-in",
      message: "Open Traycer and sign in to share.",
    });
  });

  it.each([
    {
      change: "a sign-out",
      apply: (items: MemoryShareItems) => {
        items.values.delete(SHARED_CREDENTIALS_KEY);
      },
      message: "Open Traycer and sign in to share.",
    },
    {
      change: "another account",
      apply: (items: MemoryShareItems) => {
        items.signIn(
          credentials("user-other", "family-other", 0, MY_SIGN_IN.savedAt),
        );
      },
      message: "You switched accounts in Traycer. Close this and share again.",
    },
    {
      change: "a new login of the same account",
      apply: (items: MemoryShareItems) => {
        items.signIn(credentials(ME, "family-again", 0, MY_SIGN_IN.savedAt));
      },
      message: "You switched accounts in Traycer. Close this and share again.",
    },
  ])(
    "stops, and empties the token a connection holds, after $change",
    async ({ apply, message }) => {
      const items = signedInItems(false);
      const signIn = await opened(items);
      const lease = await signIn.bearer();
      apply(items);

      await expect(signIn.bearer()).rejects.toMatchObject({
        code: "sign-in",
        message,
      });

      expect(() => lease.getBearerToken()).toThrow("No bearer available");
    },
  );

  it("refreshes once for callers that ask together, and rotates the lease they hold", async () => {
    const items = signedInItems(false);
    const signIn = await opened(items);
    const lease = await signIn.bearer();

    await Promise.all([
      signIn.refresh(MY_SIGN_IN.token),
      signIn.refresh(MY_SIGN_IN.token),
    ]);

    expect(authn.requests).toHaveLength(1);
    expect(stored(items)).toMatchObject({
      refreshToken: "refresh-family-me-1",
      user: MY_SIGN_IN.user,
    });
    expect(stored(items)).toMatchObject({ token: lease.getBearerToken() });
    expect(lease.getBearerToken()).not.toBe(MY_SIGN_IN.token);
  });

  it("spends nothing when the app already replaced the token", async () => {
    const items = signedInItems(false);
    const signIn = await opened(items);
    const newer = credentials(ME, "family-me", 5, "2026-01-02T00:00:00.000Z");
    items.signIn(newer);

    await signIn.refresh(MY_SIGN_IN.token);

    expect(authn.requests).toEqual([]);
    expect((await signIn.bearer()).getBearerToken()).toBe(newer.token);
  });

  it("does not bring back a sign-in the app ended while its refresh was out", async () => {
    const items = signedInItems(false);
    const signIn = await opened(items);
    authn.onRequest = () => {
      items.values.delete(SHARED_CREDENTIALS_KEY);
    };

    await expect(signIn.refresh(MY_SIGN_IN.token)).rejects.toMatchObject({
      code: "sign-in",
    });

    expect(authn.requests).toHaveLength(1);
    expect(stored(items)).toBeNull();
  });

  it("keeps a pair the app saved while its refresh was out", async () => {
    const items = signedInItems(false);
    const signIn = await opened(items);
    const newer = credentials(ME, "family-me", 5, "2026-01-02T00:00:00.000Z");
    authn.onRequest = () => items.signIn(newer);

    await signIn.refresh(MY_SIGN_IN.token);

    expect(stored(items)).toEqual(newer);
    expect((await signIn.bearer()).getBearerToken()).toBe(newer.token);
  });

  it("reads only the choices saved for its own account", async () => {
    const items = signedInItems(true);
    const signIn = await opened(items);
    await expect(signIn.choices()).resolves.toMatchObject({
      tracyEnabled: true,
    });

    items.choose({
      userId: "user-other",
      tracyEnabled: true,
      accountContext: { type: "PERSONAL" },
      tracySettings: NO_TRACY_SETTINGS,
    });

    await expect(signIn.choices()).resolves.toBeNull();
  });
});

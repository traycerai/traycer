import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { MobileRunnerHost } from "../src/mobile-runner-host";
import { ShareSignIn } from "../src/share/share-sign-in";
import { SHARED_CREDENTIALS_KEY } from "../src/share/shared-items";
import {
  MobileSharedSignIn,
  type ShareExtensionPluginSlice,
} from "../src/shared-sign-in";
import {
  AUTHN_BASE_URL,
  FakeRefresh,
  ME,
  MemoryShareItems,
  credentials,
} from "./share-test-support";

const secure = vi.hoisted(() => ({ values: new Map<string, string>() }));

vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    keys: async () => ({ value: [...secure.values.keys()] }),
    get: async ({ key }: { readonly key: string }) => {
      const value = secure.values.get(key);
      if (value === undefined) {
        throw new Error("Item with given key does not exist");
      }
      return { value };
    },
    set: async (options: { readonly key: string; readonly value: string }) => {
      secure.values.set(options.key, options.value);
      return { value: true };
    },
    remove: async ({ key }: { readonly key: string }) => {
      secure.values.delete(key);
      return { value: true };
    },
  },
}));

/** The shared keychain group and the suggestion iOS keeps, behind the plugin. */
class FakeShareExtension implements ShareExtensionPluginSlice {
  readonly items = new MemoryShareItems();
  suggestion: string | null = null;
  fails = false;

  async get({ key }: { readonly key: string }) {
    this.check();
    return { value: await this.items.get(key) };
  }

  async set({ key, value }: { readonly key: string; readonly value: string }) {
    this.check();
    await this.items.set(key, value);
  }

  async clear() {
    this.check();
    this.items.values.clear();
    this.suggestion = null;
  }

  async donateTracy({ userId }: { readonly userId: string }) {
    this.check();
    this.suggestion = userId;
  }

  async withdrawTracy() {
    this.check();
    this.suggestion = null;
  }

  shared(): unknown {
    const raw = this.items.values.get(SHARED_CREDENTIALS_KEY);
    return raw === undefined ? null : JSON.parse(raw);
  }

  private check(): void {
    if (this.fails) throw new Error("the keychain is unavailable");
  }
}

const SIGNED_IN = credentials(ME, "family-me", 0, "2026-01-01T00:00:00.000Z");
/** What the extension leaves after refreshing, later than any sign-in here. */
const REFRESHED = credentials(ME, "family-me", 7, "2099-01-01T00:00:00.000Z");

let extension = new FakeShareExtension();
let authn = new FakeRefresh();
let visibility: DocumentVisibilityState = "visible";

/** A new app process over the same keychain. */
function host(): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: AUTHN_BASE_URL,
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    serverBaseUrl: "http://localhost:5010",
    iapKey: null,
    iapAudience: "",
    fleetHostIds: null,
    pushRegistration: null,
    openPushSettings: null,
    returnScheme: null,
    authSheet: null,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    connectorReturns: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    shareExtension: new MobileSharedSignIn(extension),
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    deliveredNotifications: null,
    voiceAudio: null,
    hostPageView: null,
    webhookLinks: null,
    connectorAppLinks: null,
    connectorLinks: null,
  });
}

async function signIn(
  app: MobileRunnerHost,
  login: StoredCredentials,
): Promise<void> {
  await app.tokenStore.signIn(
    { token: login.token, refreshToken: login.refreshToken },
    login.user,
  );
}

function resume(): void {
  visibility = "hidden";
  document.dispatchEvent(new Event("visibilitychange"));
  visibility = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
}

function rotate(app: MobileRunnerHost, login: StoredCredentials) {
  return app.tokenStore.rotate({ userId: login.user.id, token: login.token });
}

beforeEach(() => {
  secure.values.clear();
  extension = new FakeShareExtension();
  authn = new FakeRefresh();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit | undefined) =>
      authn.fetch(input, init),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a pair the share extension refreshed", () => {
  it("is taken when the app starts", async () => {
    await signIn(host(), SIGNED_IN);
    extension.items.signIn(REFRESHED);

    const app = host();

    await vi.waitFor(async () =>
      expect(await app.tokenStore.get()).toMatchObject(REFRESHED),
    );
  });

  it("is taken when the app resumes", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    extension.items.signIn(REFRESHED);

    resume();

    await vi.waitFor(async () =>
      expect(await app.tokenStore.get()).toMatchObject(REFRESHED),
    );
  });

  it("is taken before the app would spend the older one", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    extension.items.signIn(REFRESHED);

    const result = await rotate(app, SIGNED_IN);

    expect(result).toMatchObject({ pair: { token: REFRESHED.token } });
    expect(authn.requests).toEqual([]);
    await expect(app.tokenStore.get()).resolves.toMatchObject(REFRESHED);
  });

  it.each([
    {
      whose: "another account's",
      left: credentials(
        "user-other",
        "family-other",
        1,
        "2099-01-01T00:00:00.000Z",
      ),
    },
    {
      whose: "another login's of the same account",
      left: credentials(ME, "family-again", 1, "2099-01-01T00:00:00.000Z"),
    },
    {
      whose: "an older one",
      left: credentials(ME, "family-me", 1, "2000-01-01T00:00:00.000Z"),
    },
  ])("is not taken when it is $whose", async ({ left }) => {
    const app = host();
    await signIn(app, SIGNED_IN);
    extension.items.signIn(left);

    resume();

    // The app puts its own pair back over it.
    await vi.waitFor(() =>
      expect(extension.shared()).toMatchObject({
        refreshToken: SIGNED_IN.refreshToken,
      }),
    );
    await expect(app.tokenStore.get()).resolves.toMatchObject({
      refreshToken: SIGNED_IN.refreshToken,
    });
  });
});

describe("the shared copy across sign-out and sign-in", () => {
  it("is cleared at sign-out, and a pair written after it does not sign the app back in", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    await app.shareExtension?.messagedTracy(ME);

    await app.tokenStore.delete(undefined);

    expect(extension.shared()).toBeNull();
    expect(extension.suggestion).toBeNull();

    extension.items.signIn(REFRESHED);
    resume();
    await expect(rotate(app, SIGNED_IN)).resolves.toMatchObject({
      outcome: "deleted",
    });
    await expect(host().tokenStore.get()).resolves.toBeNull();
  });

  it("drops the last account's suggestion when another signs in over it", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    await app.shareExtension?.messagedTracy(ME);
    const other = credentials(
      "user-other",
      "family-other",
      0,
      "2026-01-02T00:00:00.000Z",
    );

    await signIn(app, other);

    expect(extension.suggestion).toBeNull();
    expect(extension.shared()).toMatchObject({ token: other.token });
  });
});

describe("one rotation code for the app and the extension", () => {
  it("sends the code the extension saved on the app's next refresh of that token", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    authn.loseReplies = true;
    await expect(sheet.refresh(SIGNED_IN.token)).rejects.toMatchObject({
      code: "offline",
    });
    authn.loseReplies = false;

    await expect(rotate(app, SIGNED_IN)).resolves.toMatchObject({
      outcome: "applied",
    });

    expect(authn.requests).toHaveLength(2);
    expect(authn.requests[1]).toEqual(authn.requests[0]);
  });
});

describe("the choices a share follows", () => {
  it("reach the extension, and turning Tracy off withdraws the suggestion", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    await app.shareExtension?.messagedTracy(ME);

    await app.shareExtension?.setChoices({
      userId: ME,
      tracyEnabled: false,
      accountContext: { type: "TEAM", teamId: "team-1" },
    });

    await expect(sheet.choices()).resolves.toMatchObject({
      tracyEnabled: false,
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    expect(extension.suggestion).toBeNull();
  });
});

describe("a share plugin that fails", () => {
  it("breaks no sign-in, refresh or sign-out", async () => {
    extension.fails = true;
    const app = host();

    await signIn(app, SIGNED_IN);
    await expect(rotate(app, SIGNED_IN)).resolves.toMatchObject({
      outcome: "applied",
    });
    await expect(app.tokenStore.get()).resolves.toMatchObject({
      refreshToken: "refresh-family-me-1",
    });
    await app.tokenStore.delete(undefined);

    await expect(app.tokenStore.get()).resolves.toBeNull();
  });
});

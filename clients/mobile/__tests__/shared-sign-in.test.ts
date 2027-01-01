import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import { MobileRunnerHost } from "../src/mobile-runner-host";
import { ShareSignIn, type ShareItems } from "../src/share/share-sign-in";
import {
  SHARED_CONTEXT_KEY,
  SHARED_CREDENTIALS_KEY,
  SHARED_ROTATION_CODE_KEY,
} from "../src/share/shared-items";
import {
  MobileSharedSignIn,
  type ShareExtensionPluginSlice,
} from "../src/shared-sign-in";
import {
  AUTHN_BASE_URL,
  FakeRefresh,
  ME,
  MemoryShareItems,
  NO_TRACY_SETTINGS,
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
  /** The choices alone cannot be written. */
  choicesFail = false;
  /** Runs after a rotation code is read, before the answer is handed back. */
  afterCodeRead: () => Promise<void> = () => Promise.resolve();
  /** Runs before the choices are written. */
  beforeChoicesWrite: () => Promise<void> = () => Promise.resolve();
  /** Runs before the suggestion is withdrawn. */
  beforeWithdraw: () => Promise<void> = () => Promise.resolve();
  /** Runs before the suggestion is donated. */
  beforeDonate: () => Promise<void> = () => Promise.resolve();
  /** Runs before a `replace`. */
  beforeReplace: () => Promise<void> = () => Promise.resolve();

  async get({ key }: { readonly key: string }) {
    this.check();
    const value = await this.items.get(key);
    if (key === SHARED_ROTATION_CODE_KEY) await this.afterCodeRead();
    return { value };
  }

  async replace(options: {
    readonly key: string;
    readonly expected: string | null;
    readonly value: string;
  }) {
    this.check();
    await this.beforeReplace();
    return {
      replaced: await this.items.replace(
        options.key,
        options.expected,
        options.value,
      ),
    };
  }

  async set({ key, value }: { readonly key: string; readonly value: string }) {
    this.check();
    if (this.choicesFail && key === SHARED_CONTEXT_KEY) {
      throw new Error("the choices cannot be written");
    }
    if (key === SHARED_CONTEXT_KEY) await this.beforeChoicesWrite();
    await this.items.set(key, value);
  }

  async remove({ key }: { readonly key: string }) {
    this.check();
    this.items.values.delete(key);
  }

  async clear() {
    this.check();
    this.items.values.clear();
    this.suggestion = null;
  }

  async donateTracy({ userId }: { readonly userId: string }) {
    this.check();
    await this.beforeDonate();
    this.suggestion = userId;
  }

  async withdrawTracy() {
    this.check();
    await this.beforeWithdraw();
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

  it("keeps the extension's code in the app's own item once the app has read it", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    authn.loseReplies = true;
    await expect(sheet.refresh(SIGNED_IN.token)).rejects.toMatchObject({
      code: "offline",
    });
    await rotate(app, SIGNED_IN);
    extension.items.values.delete(SHARED_ROTATION_CODE_KEY);
    authn.loseReplies = false;

    await expect(rotate(host(), SIGNED_IN)).resolves.toMatchObject({
      outcome: "applied",
    });

    expect(authn.requests).toHaveLength(3);
    expect(authn.requests[2]).toEqual(authn.requests[0]);
  });
});

describe("a rotation code the shared item cannot take", () => {
  it("is kept by the app, which sends it again after a restart", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    // The code of a token spent before this one.
    await extension.items.set(
      SHARED_ROTATION_CODE_KEY,
      JSON.stringify({
        spentTokenDigest: "an-older-token",
        rotationCode: "A".repeat(43),
      }),
    );
    extension.beforeReplace = () =>
      Promise.reject(new Error("the keychain is unavailable"));
    authn.loseReplies = true;
    await rotate(app, SIGNED_IN);
    authn.loseReplies = false;

    await expect(rotate(host(), SIGNED_IN)).resolves.toMatchObject({
      outcome: "applied",
    });

    expect(authn.requests).toHaveLength(2);
    expect(authn.requests[1]).toEqual(authn.requests[0]);
  });
});

describe("when the app and the extension both find no code for a token", () => {
  function signal(): {
    readonly done: Promise<void>;
    readonly fire: () => void;
  } {
    let fire = (): void => undefined;
    const done = new Promise<void>((resolve) => {
      fire = resolve;
    });
    return { done, fire };
  }

  it.each(["app", "extension"] as const)(
    "both send the code the %s saved first, and the app keeps it",
    async (first) => {
      const app = host();
      await signIn(app, SIGNED_IN);
      const appRead = signal();
      const sheetRead = signal();
      const written = signal();
      // Neither writes until both have read that there is no code.
      extension.afterCodeRead = () => {
        appRead.fire();
        return sheetRead.done;
      };
      if (first === "extension") extension.beforeReplace = () => written.done;
      const sheetItems: ShareItems = {
        get: async (key) => {
          const value = await extension.items.get(key);
          if (key !== SHARED_ROTATION_CODE_KEY) return value;
          sheetRead.fire();
          await appRead.done;
          return value;
        },
        set: (key, value) => extension.items.set(key, value),
        replace: async (key, expected, value) => {
          const isCode = key === SHARED_ROTATION_CODE_KEY;
          if (isCode && first === "app") await written.done;
          const replaced = await extension.items.replace(key, expected, value);
          if (isCode) written.fire();
          return replaced;
        },
      };
      if (first === "app") {
        const replace = extension.replace.bind(extension);
        extension.replace = async (options) => {
          const answer = await replace(options);
          written.fire();
          return answer;
        };
      }
      const sheet = await ShareSignIn.open(sheetItems, AUTHN_BASE_URL);

      await Promise.all([
        sheet.refresh(SIGNED_IN.token),
        rotate(app, SIGNED_IN),
      ]);

      expect(authn.requests).toHaveLength(2);
      expect(authn.requests[1].rotationCode).toBe(
        authn.requests[0].rotationCode,
      );
      const own: unknown = JSON.parse(
        secure.values.get("traycer.rotation-code") ?? "null",
      );
      expect(own).toMatchObject({
        rotationCode: authn.requests[0].rotationCode,
      });
    },
  );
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
      tracySettings: NO_TRACY_SETTINGS,
    });

    await expect(sheet.choices()).resolves.toMatchObject({
      tracyEnabled: false,
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    expect(extension.suggestion).toBeNull();
  });

  const CHOICES = {
    userId: ME,
    tracyEnabled: true,
    accountContext: { type: "PERSONAL" },
    tracySettings: NO_TRACY_SETTINGS,
  } as const;

  it("are saved again when the same account signs in after a clear", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    await app.shareExtension?.setChoices(CHOICES);
    await app.tokenStore.delete(undefined);

    await signIn(app, SIGNED_IN);

    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    await expect(sheet.choices()).resolves.toMatchObject(CHOICES);
  });

  it("are removed alone when turning Tracy off cannot be saved, until resume", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    await app.shareExtension?.setChoices(CHOICES);
    await app.shareExtension?.messagedTracy(ME);
    await extension.items.set(SHARED_ROTATION_CODE_KEY, "a saved code");
    extension.choicesFail = true;

    await app.shareExtension?.setChoices({ ...CHOICES, tracyEnabled: false });

    expect([...extension.items.values.keys()].sort()).toEqual(
      [SHARED_CREDENTIALS_KEY, SHARED_ROTATION_CODE_KEY].sort(),
    );
    expect(extension.suggestion).toBeNull();

    extension.choicesFail = false;
    resume();

    await vi.waitFor(async () => {
      const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
      await expect(sheet.choices()).resolves.toMatchObject({
        tracyEnabled: false,
      });
    });
  });

  it("stay the last ones made while an earlier write is still under way", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    extension.beforeChoicesWrite = () => {
      extension.beforeChoicesWrite = () => Promise.resolve();
      return held;
    };

    const first = app.shareExtension?.setChoices(CHOICES);
    const last = app.shareExtension?.setChoices({
      ...CHOICES,
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
    release();
    await Promise.all([first, last]);

    await expect(sheet.choices()).resolves.toMatchObject({
      accountContext: { type: "TEAM", teamId: "team-1" },
    });
  });

  it("are not held back or undone by a slow withdrawal of the suggestion", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = (): void => undefined;
    const withdrawing = new Promise<void>((resolve) => {
      reached = resolve;
    });
    extension.beforeWithdraw = () => {
      reached();
      return held;
    };
    const off = app.shareExtension?.setChoices({
      ...CHOICES,
      tracyEnabled: false,
    });

    await withdrawing;

    await app.shareExtension?.setChoices(CHOICES);
    const messaged = app.shareExtension?.messagedTracy(ME);
    await expect(sheet.choices()).resolves.toMatchObject({
      tracyEnabled: true,
    });
    release();
    await Promise.all([off, messaged]);

    expect(extension.suggestion).toBe(ME);
  });

  it("keep the suggestion of a message sent after Tracy was turned on again", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    extension.beforeChoicesWrite = () => held;
    const off = app.shareExtension?.setChoices({
      ...CHOICES,
      tracyEnabled: false,
    });
    const on = app.shareExtension?.setChoices(CHOICES);
    const messaged = app.shareExtension?.messagedTracy(ME);

    release();
    await Promise.all([off, on, messaged]);

    expect(extension.suggestion).toBe(ME);
  });

  it("leave no suggestion of an account that signed out while it was waiting", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = (): void => undefined;
    const donating = new Promise<void>((resolve) => {
      reached = resolve;
    });
    extension.beforeDonate = () => {
      extension.beforeDonate = () => Promise.resolve();
      reached();
      return held;
    };
    const first = app.shareExtension?.messagedTracy(ME);
    await donating;
    const second = app.shareExtension?.messagedTracy(ME);

    await app.tokenStore.delete(undefined);
    expect(extension.shared()).toBeNull();
    release();
    await Promise.all([first, second]);
    await app.shareExtension?.messagedTracy(ME);

    expect(extension.suggestion).toBeNull();
  });

  it("are tried again on resume when saving them failed", async () => {
    const app = host();
    await signIn(app, SIGNED_IN);
    const sheet = await ShareSignIn.open(extension.items, AUTHN_BASE_URL);
    extension.fails = true;
    await app.shareExtension?.setChoices(CHOICES);
    extension.fails = false;
    await expect(sheet.choices()).resolves.toBeNull();

    resume();

    await vi.waitFor(async () =>
      expect(await sheet.choices()).toMatchObject(CHOICES),
    );
  });
});

describe("a share plugin that fails", () => {
  it("breaks no sign-in or refresh", async () => {
    extension.fails = true;
    const app = host();

    await signIn(app, SIGNED_IN);
    await expect(rotate(app, SIGNED_IN)).resolves.toMatchObject({
      outcome: "applied",
    });

    await expect(app.tokenStore.get()).resolves.toMatchObject({
      refreshToken: "refresh-family-me-1",
    });
  });

  it.each([
    {
      ending: "a sign-out",
      end: (app: MobileRunnerHost) => app.tokenStore.delete(undefined),
    },
    {
      ending: "a sign-in by another account",
      end: (app: MobileRunnerHost) =>
        signIn(
          app,
          credentials(
            "user-other",
            "family-other",
            0,
            "2026-01-02T00:00:00.000Z",
          ),
        ),
    },
  ])(
    "fails $ending and keeps the stored login while it cannot clear",
    async ({ end }) => {
      const app = host();
      await signIn(app, SIGNED_IN);
      extension.fails = true;

      await expect(end(app)).rejects.toThrow("the keychain is unavailable");

      await expect(host().tokenStore.get()).resolves.toMatchObject({
        refreshToken: SIGNED_IN.refreshToken,
        user: SIGNED_IN.user,
      });
    },
  );
});

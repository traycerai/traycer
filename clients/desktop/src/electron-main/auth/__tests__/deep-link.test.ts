import { beforeEach, describe, expect, it, vi } from "vitest";

const { appListeners, appState } = vi.hoisted(() => ({
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  appState: {
    packaged: true,
    registered: true,
    environment: "production" as "production" | "dev",
  },
}));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return appState.packaged;
    },
    setAsDefaultProtocolClient: vi.fn(),
    isDefaultProtocolClient: vi.fn(() => appState.registered),
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      appListeners.set(event, listener);
    }),
    whenReady: vi.fn(() => Promise.resolve()),
  },
}));

vi.mock("electron-log", () => ({
  default: {
    transports: {
      file: { level: "info" },
      console: { level: "info" },
    },
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../../config", () => ({
  config: {
    get environment() {
      return appState.environment;
    },
  },
  get DESKTOP_PROTOCOL_SCHEME() {
    return appState.environment === "dev" ? "traycer-dev" : "traycer";
  },
}));

function fireOpenUrl(url: string): void {
  const openUrl = appListeners.get("open-url");
  openUrl?.({ preventDefault: () => undefined }, url);
}

function fakeConnectorLink(scheme: string): string {
  const attempt = "550e8400e29b41d4a716446655440000".match(/../g);
  if (attempt === null) throw new Error("invalid test UUID");
  const bytes = Uint8Array.from([
    ...attempt.map((byte) => Number.parseInt(byte, 16)),
    ...Array.from({ length: 32 }, (_, index) => index + 1),
  ]);
  const fragment = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${scheme}://connector/return#${fragment}`;
}

const CHAT_LINK_IDS = [
  "550e8400-e29b-41d4-a716-446655440000",
  "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
  "7c9e6679-7425-40de-944b-e07fc1f90ae7",
] as const;

function chatLinkUrl(scheme: string): string {
  return `${scheme}://open/${CHAT_LINK_IDS.join("/")}`;
}

const CHAT_LINK = {
  kind: "chatLink",
  epicId: CHAT_LINK_IDS[0],
  botChatId: CHAT_LINK_IDS[1],
  chatId: CHAT_LINK_IDS[2],
};

const ENVIRONMENT_ID = "env_01M58F897MYSJ077J7VCBWSRW2";

function connectorLinkUrl(scheme: string): string {
  return `${scheme}://connector/open?environment=${ENVIRONMENT_ID}&service=sentry`;
}

const CONNECTOR_LINK = {
  kind: "connectorLink",
  environmentId: ENVIRONMENT_ID,
  catalogueId: "sentry",
};

const APP_LINKS = [
  { name: "a chat link", url: chatLinkUrl("traycer"), link: CHAT_LINK },
  {
    name: "a connector link",
    url: connectorLinkUrl("traycer"),
    link: CONNECTOR_LINK,
  },
];

describe("registerDeepLinkHandling (separate auth and connector return handlers)", () => {
  beforeEach(() => {
    appListeners.clear();
    appState.packaged = true;
    appState.registered = true;
    appState.environment = "production";
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("registers the traycer:// protocol scheme", async () => {
    const electron = await import("electron");
    const mod = await import("../deep-link");
    mod.registerDeepLinkHandling(
      () => undefined,
      () => undefined,
      () => undefined,
      () => undefined,
      () => undefined,
    );
    expect(electron.app.setAsDefaultProtocolClient).toHaveBeenCalled();
  });

  it("fires only the payload-free sign-in signal on an auth callback", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      appLink,
      () => undefined,
    );

    fireOpenUrl("traycer://auth/callback");

    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(authReturn).toHaveBeenCalledWith();
    expect(connectorReturn).not.toHaveBeenCalled();
    expect(connectorLink).not.toHaveBeenCalled();
    expect(appLink).not.toHaveBeenCalled();
  });

  it("tolerates a stray legacy fake code by keeping the auth signal payload-free", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      appLink,
      () => undefined,
      () => undefined,
    );

    fireOpenUrl(
      "traycer://auth/callback?code=recorded-fake-code&error=ignored",
    );

    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(authReturn).toHaveBeenCalledWith();
    expect(connectorReturn).not.toHaveBeenCalled();
  });

  it("tolerates a trailing slash in the callback path", async () => {
    const mod = await import("../deep-link");
    const handler = vi.fn();
    mod.registerDeepLinkHandling(
      handler,
      () => undefined,
      () => undefined,
      () => undefined,
      () => undefined,
    );

    fireOpenUrl("traycer://auth/callback/");

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("ignores non-auth traycer deep links and non-traycer URIs", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      appLink,
      () => undefined,
    );

    fireOpenUrl("traycer://session/fake");
    fireOpenUrl(
      "https://example.invalid/auth/callback?code=recorded-fake-code",
    );

    expect(authReturn).not.toHaveBeenCalled();
    expect(connectorReturn).not.toHaveBeenCalled();
    expect(connectorLink).not.toHaveBeenCalled();
    expect(appLink).not.toHaveBeenCalled();
  });

  it("hands the places the website opens to the app link handler only", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      appLink,
      () => undefined,
    );
    const ticket = "ticket_0123456789-abcdef";

    fireOpenUrl("traycer://settings/connectors/telegram");
    fireOpenUrl(`traycer://connect/telegram/${ticket}`);

    expect(appLink.mock.calls).toEqual([
      [{ kind: "telegram-settings" }],
      [{ kind: "telegram-ticket", ticket }],
    ]);
    expect(connectorLink).not.toHaveBeenCalled();
    expect(authReturn).not.toHaveBeenCalled();
    expect(connectorReturn).not.toHaveBeenCalled();
  });

  it("delivers a strict connector return only to its separate callback", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      appLink,
      () => undefined,
    );

    fireOpenUrl(fakeConnectorLink("traycer"));
    fireOpenUrl("traycer://connector/return#malformed-fake-return");

    expect(connectorLink).not.toHaveBeenCalled();
    expect(authReturn).not.toHaveBeenCalled();
    expect(appLink).not.toHaveBeenCalled();
    expect(connectorReturn).toHaveBeenCalledTimes(1);
    expect(connectorReturn).toHaveBeenCalledWith({
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
    });
  });

  it("routes synthetic second-instance links through the same separate callbacks", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      appLink,
      () => undefined,
      () => undefined,
    );
    const secondInstance = appListeners.get("second-instance");

    secondInstance?.({}, [
      "traycer://auth/callback",
      fakeConnectorLink("traycer"),
    ]);

    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(connectorReturn).toHaveBeenCalledWith({
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
    });
    expect(connectorReturn).toHaveBeenCalledTimes(1);
  });

  it("delivers a link to a connector to its handler and no other", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const appLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      appLink,
      () => undefined,
    );

    fireOpenUrl(
      "traycer://settings/connectors/gitlab?environment=env-a&press=a1b2",
    );
    fireOpenUrl("traycer-dev://settings/connectors/gitlab");
    fireOpenUrl("traycer://auth/callback");
    fireOpenUrl(fakeConnectorLink("traycer"));

    expect(connectorLink).toHaveBeenCalledExactlyOnceWith({
      catalogueId: "gitlab",
      environmentId: "env-a",
    });
    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(connectorReturn).toHaveBeenCalledTimes(1);
    expect(appLink).not.toHaveBeenCalled();
  });

  describe.each(APP_LINKS)("$name", ({ url, link }) => {
    it.each([
      [
        "open-url",
        (uri: string) => {
          fireOpenUrl(uri);
        },
      ],
      [
        "a second instance's argv",
        (uri: string) => {
          appListeners.get("second-instance")?.({}, ["traycer-desktop", uri]);
        },
      ],
    ])("reaches only its own handler from %s", async (_label, deliver) => {
      const mod = await import("../deep-link");
      const authReturn = vi.fn();
      const connectorReturn = vi.fn();
      const connectorLink = vi.fn();
      const appLink = vi.fn();
      mod.registerDeepLinkHandling(
        authReturn,
        connectorReturn,
        connectorLink,
        appLink,
        () => undefined,
      );

      deliver(url);

      expect(appLink.mock.calls).toEqual([[link]]);
      expect(authReturn).not.toHaveBeenCalled();
      expect(connectorReturn).not.toHaveBeenCalled();
    });

    it("is delivered from the start's own argv", async () => {
      const mod = await import("../deep-link");
      const authReturn = vi.fn();
      const connectorReturn = vi.fn();
      const connectorLink = vi.fn();
      const appLink = vi.fn();
      const argv = process.argv;
      process.argv = [...argv, url];
      try {
        mod.registerDeepLinkHandling(
          authReturn,
          connectorReturn,
          connectorLink,
          appLink,
          () => undefined,
        );
        // The start's argv is read once the app is ready.
        await Promise.resolve();
      } finally {
        process.argv = argv;
      }

      expect(appLink.mock.calls).toEqual([[link]]);
      expect(authReturn).not.toHaveBeenCalled();
      expect(connectorReturn).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["Webhook's address", "traycer://settings/connectors/webhook", "webhook"],
    [
      "another connector's address",
      "traycer://settings/connectors/gitlab",
      "connectorLink",
    ],
    ["a chat link", chatLinkUrl("traycer"), "appLink"],
    ["a connector return", fakeConnectorLink("traycer"), "connectorReturn"],
    ["a sign-in return", "traycer://auth/callback", "authReturn"],
  ])("hands %s to its own handler alone, once", async (_name, url, own) => {
    const mod = await import("../deep-link");
    const handlers = {
      authReturn: vi.fn(),
      connectorReturn: vi.fn(),
      connectorLink: vi.fn(),
      appLink: vi.fn(),
      webhook: vi.fn(),
    };
    mod.registerDeepLinkHandling(
      handlers.authReturn,
      handlers.connectorReturn,
      handlers.connectorLink,
      handlers.appLink,
      handlers.webhook,
    );

    fireOpenUrl(url);

    expect(
      Object.entries(handlers).flatMap(([name, handler]) =>
        handler.mock.calls.map(() => name),
      ),
    ).toEqual([own]);
  });

  it("routes a Discord new-bot callback to the app-link handler", async () => {
    const mod = await import("../deep-link");
    const handlers = {
      authReturn: vi.fn(),
      connectorReturn: vi.fn(),
      connectorLink: vi.fn(),
      appLink: vi.fn(),
      webhook: vi.fn(),
    };
    mod.registerDeepLinkHandling(
      handlers.authReturn,
      handlers.connectorReturn,
      handlers.connectorLink,
      handlers.appLink,
      handlers.webhook,
    );

    const search = new URLSearchParams({
      newBot: "discord",
      server: "Acme & Friends / Support",
    });
    fireOpenUrl(`traycer://auth/callback?${search.toString()}`);

    expect(handlers.appLink).toHaveBeenCalledExactlyOnceWith({
      kind: "discord-new-bot",
      server: "Acme & Friends / Support",
    });
    expect(handlers.authReturn).not.toHaveBeenCalled();
  });

  it("hands a malformed chat link to no handler, and a sign-in return never to the chat link one", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const chatLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      chatLink,
      () => undefined,
    );

    fireOpenUrl(`${chatLinkUrl("traycer")}/`);
    fireOpenUrl("traycer://open/not-a-task/not-a-bot/not-a-chat");

    expect(authReturn).not.toHaveBeenCalled();
    expect(connectorReturn).not.toHaveBeenCalled();
    expect(connectorLink).not.toHaveBeenCalled();
    expect(chatLink).not.toHaveBeenCalled();

    fireOpenUrl("traycer://auth/callback");

    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(chatLink).not.toHaveBeenCalled();
  });

  const webhookAddress = "traycer://settings/connectors/webhook";
  const pressedAddress = `${webhookAddress}?press=press-1&environment=env-1`;

  it.each([
    {
      arrival: "open-url",
      deliver: () => fireOpenUrl(pressedAddress),
      argv: [],
      live: true,
    },
    {
      arrival: "second-instance",
      deliver: () =>
        appListeners.get("second-instance")?.({}, [pressedAddress]),
      argv: [],
      live: true,
    },
    {
      arrival: "a cold start's argv",
      deliver: () => undefined,
      argv: [pressedAddress],
      live: false,
    },
  ])(
    "gives the Webhook address from $arrival to its own handler only",
    async ({ deliver, argv, live }) => {
      const electron = await import("electron");
      const mod = await import("../deep-link");
      const authReturn = vi.fn();
      const connectorReturn = vi.fn();
      const connectorLink = vi.fn();
      const chatLink = vi.fn();
      const webhookLink = vi.fn();
      const originalArgv = process.argv;
      process.argv = [...originalArgv, ...argv];
      try {
        mod.registerDeepLinkHandling(
          authReturn,
          connectorReturn,
          connectorLink,
          chatLink,
          webhookLink,
        );
        deliver();
        // A cold start's argv is read once the app is ready.
        await electron.app.whenReady();
      } finally {
        process.argv = originalArgv;
      }

      expect(webhookLink).toHaveBeenCalledExactlyOnceWith(
        { press: "press-1", environmentId: "env-1" },
        live,
      );
      expect(authReturn).not.toHaveBeenCalled();
      expect(connectorReturn).not.toHaveBeenCalled();
      expect(connectorLink).not.toHaveBeenCalled();
      expect(chatLink).not.toHaveBeenCalled();
    },
  );

  it("gives a changed Webhook address to no handler", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const connectorLink = vi.fn();
    const chatLink = vi.fn();
    const webhookLink = vi.fn();
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      connectorLink,
      chatLink,
      webhookLink,
    );

    fireOpenUrl(`${webhookAddress}?bot=a`);
    fireOpenUrl("traycer-dev://settings/connectors/webhook");

    expect(authReturn).not.toHaveBeenCalled();
    expect(connectorReturn).not.toHaveBeenCalled();
    expect(connectorLink).not.toHaveBeenCalled();
    expect(chatLink).not.toHaveBeenCalled();
    expect(webhookLink).not.toHaveBeenCalled();
  });

  it("exposes the return scheme only when packaged and registered with the OS", async () => {
    const electron = await import("electron");
    const mod = await import("../deep-link");
    expect(mod.connectorReturnScheme()).toBe("traycer");

    appState.packaged = false;
    expect(mod.connectorReturnScheme()).toBeNull();

    appState.packaged = true;
    appState.registered = false;
    expect(mod.connectorReturnScheme()).toBeNull();
    expect(electron.app.isDefaultProtocolClient).toHaveBeenCalled();
  });

  it("does not log callback bytes while handling auth or malformed returns", async () => {
    const logger = await import("electron-log");
    const mod = await import("../deep-link");
    mod.registerDeepLinkHandling(
      () => undefined,
      () => undefined,
      () => undefined,
      () => undefined,
      () => undefined,
    );

    fireOpenUrl("traycer://auth/callback?code=recorded-fake-code");
    fireOpenUrl("traycer://connector/return#recorded-fake-receipt");

    expect(
      JSON.stringify(vi.mocked(logger.default.info).mock.calls),
    ).not.toContain("recorded-fake");
    expect(
      JSON.stringify(vi.mocked(logger.default.warn).mock.calls),
    ).not.toContain("recorded-fake");
  });
});

describe("registerDeepLinkHandling under a dev-desktop slot", () => {
  beforeEach(() => {
    appListeners.clear();
    appState.packaged = true;
    appState.registered = true;
    appState.environment = "production";
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("uses only the canonical registered slot scheme at the 64-character truncation boundary", async () => {
    appState.environment = "dev";
    vi.stubEnv("DEV_DESKTOP_SLOT", `${"a".repeat(63)}-tail`);
    const electron = await import("electron");
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const appLink = vi.fn();
    const scheme = mod.connectorReturnScheme();
    if (scheme === null) throw new Error("registered dev slot scheme missing");
    mod.registerDeepLinkHandling(
      authReturn,
      connectorReturn,
      appLink,
      () => undefined,
      () => undefined,
    );

    expect(scheme.slice("traycer-dev-".length)).toHaveLength(64);
    expect(scheme.endsWith("-")).toBe(true);
    expect(electron.app.setAsDefaultProtocolClient).toHaveBeenCalledWith(
      scheme,
    );

    fireOpenUrl(`${scheme}://auth/callback`);
    fireOpenUrl(fakeConnectorLink(scheme));
    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(connectorReturn).toHaveBeenCalledWith({
      attemptId: "550e8400-e29b-41d4-a716-446655440000",
      receipt: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
    });
    expect(connectorReturn).toHaveBeenCalledTimes(1);

    const otherSuffix = `${scheme.slice(0, -1)}b`;
    fireOpenUrl(`${otherSuffix}://auth/callback`);
    fireOpenUrl(fakeConnectorLink(otherSuffix));
    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(connectorReturn).toHaveBeenCalledTimes(1);
  });
});

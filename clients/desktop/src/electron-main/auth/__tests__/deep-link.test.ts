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
    );
    expect(electron.app.setAsDefaultProtocolClient).toHaveBeenCalled();
  });

  it("fires the payload-free signal on an auth callback, never the connector callback", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    mod.registerDeepLinkHandling(authReturn, connectorReturn, () => undefined);

    fireOpenUrl("traycer://auth/callback");

    expect(authReturn).toHaveBeenCalledTimes(1);
    expect(authReturn).toHaveBeenCalledWith();
    expect(connectorReturn).not.toHaveBeenCalled();
  });

  it("tolerates a stray legacy fake code by keeping the auth signal payload-free", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    mod.registerDeepLinkHandling(authReturn, connectorReturn, () => undefined);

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
    );

    fireOpenUrl("traycer://auth/callback/");

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("ignores non-auth traycer deep links and non-traycer URIs", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    mod.registerDeepLinkHandling(authReturn, connectorReturn, () => undefined);

    fireOpenUrl("traycer://session/fake");
    fireOpenUrl(
      "https://example.invalid/auth/callback?code=recorded-fake-code",
    );

    expect(authReturn).not.toHaveBeenCalled();
    expect(connectorReturn).not.toHaveBeenCalled();
  });

  it("delivers a strict connector return only to its separate callback", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    mod.registerDeepLinkHandling(authReturn, connectorReturn, () => undefined);

    fireOpenUrl(fakeConnectorLink("traycer"));
    fireOpenUrl("traycer://connector/return#malformed-fake-return");

    expect(authReturn).not.toHaveBeenCalled();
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
    mod.registerDeepLinkHandling(authReturn, connectorReturn, () => undefined);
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
      const webhookLink = vi.fn();
      const originalArgv = process.argv;
      process.argv = [...originalArgv, ...argv];
      try {
        mod.registerDeepLinkHandling(authReturn, connectorReturn, webhookLink);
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
    },
  );

  it("gives a changed Webhook address to no handler", async () => {
    const mod = await import("../deep-link");
    const authReturn = vi.fn();
    const connectorReturn = vi.fn();
    const webhookLink = vi.fn();
    mod.registerDeepLinkHandling(authReturn, connectorReturn, webhookLink);

    fireOpenUrl(`${webhookAddress}?bot=a`);
    fireOpenUrl("traycer-dev://settings/connectors/webhook");

    expect(authReturn).not.toHaveBeenCalled();
    expect(connectorReturn).not.toHaveBeenCalled();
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
    const scheme = mod.connectorReturnScheme();
    if (scheme === null) throw new Error("registered dev slot scheme missing");
    mod.registerDeepLinkHandling(authReturn, connectorReturn, () => undefined);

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

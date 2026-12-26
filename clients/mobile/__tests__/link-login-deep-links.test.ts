/**
 * The capture→route seam for a QR scanned by the SYSTEM camera. jsdom cannot
 * produce a real deep link, so what is exercised here is the boundary the OS
 * hands to: a faked `@capacitor/app` slice on one side, the subscription the
 * GUI bridge makes on the other, and the two delivery orders in between.
 *
 * The orders are the point. A WARM open has a subscriber already; a COLD start
 * does not exist yet when the URL arrives, and if the code is not retained
 * across that gap the launch that caused the sign-in is the one that loses it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkLoginDeepLinkDelivery } from "@traycer-clients/shared/platform/runner-host";
import { MobileAppLinks } from "../src/app-links";
import { MobileConnectorLinks } from "../src/connector-links";
import { MobileConnectorReturns } from "../src/connector-returns";
import { MobileWebhookLinks } from "../src/webhook-links";
import {
  CONNECTOR_RETURN_CONFIG,
  CONNECTOR_RETURN_SCHEME,
  connectorReturnDelivery,
  connectorReturnUrl,
} from "./connector-return-fixtures";
import {
  MobileLinkLoginDeepLinks,
  type AppPluginSlice,
} from "../src/link-login-deep-links";

const connectorHistory = vi.hoisted(() => ({
  value: "",
  read: vi.fn(),
  write: vi.fn(),
}));

vi.mock("../src/connector-return-store", () => ({
  privateConnectorStorage: () => ({
    readDeliveryHistory: connectorHistory.read,
    writeDeliveryHistory: connectorHistory.write,
  }),
}));

const CODE = "ABCDE-FGHJK";
const NORMALIZED = "ABCDEFGHJK";
const PAYLOAD = `https://traycer.ai/link?code=${CODE}`;

interface FakeApp {
  readonly plugin: AppPluginSlice;
  /** Lets tests await the launch callback registered by `start()`. */
  readonly launchRead: Promise<{ readonly url: string } | undefined>;
  /** Fires `appUrlOpen`, as the OS does for an app that is already running. */
  open(url: string): void;
}

/**
 * `launchUrl` is what the plugin reports for the URL that STARTED the app -
 * `undefined` when the app was opened normally, which is the plugin's own
 * spelling for "nothing launched it".
 */
function fakeApp(launchUrl: string | undefined): FakeApp {
  const listeners: ((event: { readonly url: string }) => void)[] = [];
  const launchRead = Promise.resolve(
    launchUrl === undefined ? undefined : { url: launchUrl },
  );
  return {
    launchRead,
    plugin: {
      getLaunchUrl: () => launchRead,
      addListener: (eventName, listener) => {
        void eventName;
        listeners.push(listener);
        return Promise.resolve({ remove: () => Promise.resolve() });
      },
    },
    open: (url: string) => {
      for (const listener of listeners) {
        listener({ url });
      }
    },
  };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
} {
  let resolve = (_value: T): void => undefined;
  let reject = (_reason: Error): void => undefined;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  window.localStorage.clear();
  connectorHistory.value = "";
  connectorHistory.read.mockReset();
  connectorHistory.read.mockImplementation(async () => ({
    history: connectorHistory.value,
  }));
  connectorHistory.write.mockReset();
  connectorHistory.write.mockImplementation(
    async ({ history }: { readonly history: string }) => {
      connectorHistory.value = history;
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MobileLinkLoginDeepLinks", () => {
  it("hands a place the website opens to its own listener, not to the sign-in input", async () => {
    window.localStorage.clear();
    const url = `${CONNECTOR_RETURN_SCHEME}://connect/telegram/ticket_0123456789-abcdef`;
    const app = fakeApp(url);
    const appLinks = new MobileAppLinks(CONNECTOR_RETURN_SCHEME, vi.fn());
    const offer = vi.spyOn(appLinks, "offer");
    const receiveLink = vi.fn();
    appLinks.onConnectorAppLink(receiveLink);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    const receiveCode = vi.fn();
    deepLinks.onLinkLoginCode(receiveCode);

    deepLinks.start([appLinks]);
    await app.launchRead;
    app.open(url);

    // The launch read is marked as one; a press while running is not.
    expect(offer.mock.calls).toEqual([
      [url, "launch"],
      [url, "open"],
    ]);
    expect(receiveLink).toHaveBeenCalledWith({
      kind: "telegram-ticket",
      ticket: "ticket_0123456789-abcdef",
    });
    expect(receiveCode).not.toHaveBeenCalled();
  });

  it("keeps a connector return away from the places the website opens", async () => {
    const app = fakeApp(undefined);
    const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
    const offer = vi.spyOn(returns, "offer");
    const openLink = vi.fn();
    const receiveLink = vi.fn();
    const appLinks = new MobileAppLinks(CONNECTOR_RETURN_SCHEME, openLink);
    appLinks.onConnectorAppLink(receiveLink);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([appLinks, returns]);
    await app.launchRead;

    app.open(connectorReturnUrl(0x35));

    expect(offer).toHaveReturnedWith(true);
    expect(openLink).not.toHaveBeenCalled();
    expect(receiveLink).not.toHaveBeenCalled();
  });

  it("replays a cold-start launch URL to a subscriber that arrives later", async () => {
    const app = fakeApp(PAYLOAD);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;

    // The GUI mounts only now - after the host runtime has booted.
    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    expect(received).toEqual([NORMALIZED]);
  });

  it("leaves the Webhook address to its taker and passes every other on to sign-in", async () => {
    const app = fakeApp(undefined);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    const webhookLinks = new MobileWebhookLinks("traycer");
    const opened = vi.fn();
    webhookLinks.onOpened(opened);
    deepLinks.start([webhookLinks]);
    await app.launchRead;
    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    app.open("traycer://settings/connectors/webhook");
    expect(opened).toHaveBeenCalledTimes(1);

    app.open(PAYLOAD);
    expect(received).toEqual([NORMALIZED]);
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("delivers a warm open straight to the subscriber", async () => {
    const app = fakeApp(undefined);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;
    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    app.open(PAYLOAD);

    expect(received).toEqual([NORMALIZED]);
  });

  it("still accepts the superseded traycer:// payload", async () => {
    const app = fakeApp(`traycer://link-login?code=${CODE}`);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;
    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    expect(received).toEqual([NORMALIZED]);
  });

  it("emits once when the launch URL is also announced as an open", async () => {
    // iOS can do both for a single cold launch. Two claims is not a harmless
    // repeat: the second one is rejected, and the user sees "invalid code" on
    // a sign-in that was working.
    const app = fakeApp(PAYLOAD);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;
    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    app.open(PAYLOAD);

    expect(received).toEqual([NORMALIZED]);
  });

  it("drops every URL that is not a link-login payload, silently", async () => {
    const app = fakeApp(undefined);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;
    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    // The device-approval page's return link, which fires on every browser
    // sign-in and carries no payload at all.
    app.open("traycer://auth/callback");
    app.open("https://traycer.ai/link");
    app.open("https://traycer.ai/settings?code=ABCDE-FGHJK");
    app.open("not a url");

    expect(received).toEqual([]);
  });

  it("keeps only the newest code while nothing is subscribed", async () => {
    const app = fakeApp(undefined);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;

    app.open(PAYLOAD);
    app.open("https://traycer.ai/link?code=22222-33333");

    const received: string[] = [];
    deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

    // The account holds one live unclaimed code, so the first was already dead
    // by the time the second was minted.
    expect(received).toEqual(["2222233333"]);
  });

  it("delivers a deliberate rescan once the delivery burst has passed", async () => {
    // The dedupe exists for one arrival announced twice, milliseconds apart.
    // It must not outlive that: scanning while signed in is discarded upstream
    // with a notice, and the user's answer to that notice is to sign out and
    // scan the same still-live QR again. A lifetime memory swallows exactly
    // that second, deliberate scan.
    vi.useFakeTimers();
    try {
      const app = fakeApp(undefined);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      deepLinks.start([]);
      await app.launchRead;
      const received: string[] = [];
      deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

      app.open(PAYLOAD);
      // Long enough to be a person deciding, not the OS repeating itself.
      vi.advanceTimersByTime(6_000);
      app.open(PAYLOAD);

      expect(received).toEqual([NORMALIZED, NORMALIZED]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives every accepted arrival its own identity, repeats included", async () => {
    // The consumer must be able to ask "have I acted on THIS arrival" without
    // using the code as its own identity - two arrivals of one code are a
    // rescan the second time, and a value-keyed guard cannot tell them apart.
    vi.useFakeTimers();
    try {
      const app = fakeApp(undefined);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      deepLinks.start([]);
      await app.launchRead;
      const received: LinkLoginDeepLinkDelivery[] = [];
      deepLinks.onLinkLoginCode((delivery) => received.push(delivery));

      app.open(PAYLOAD);
      vi.advanceTimersByTime(6_000);
      app.open(PAYLOAD);

      expect(received.map((delivery) => delivery.code)).toEqual([
        NORMALIZED,
        NORMALIZED,
      ]);
      expect(received[0]?.deliveryId).not.toBe(received[1]?.deliveryId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops delivering to a disposed subscriber", async () => {
    const app = fakeApp(undefined);
    const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
    deepLinks.start([]);
    await app.launchRead;
    const handler = vi.fn();
    const subscription = deepLinks.onLinkLoginCode(handler);

    subscription.dispose();
    app.open(PAYLOAD);

    expect(handler).not.toHaveBeenCalled();
  });

  it("survives a plugin that rejects, rather than failing the boot", async () => {
    const failing: AppPluginSlice = {
      getLaunchUrl: () => Promise.reject(new Error("no plugin")),
      addListener: () => Promise.reject(new Error("no plugin")),
    };
    const bothWarnings = deferred<void>();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      if (warn.mock.calls.length === 2) bothWarnings.resolve();
    });
    const deepLinks = new MobileLinkLoginDeepLinks(failing);

    try {
      expect(() => deepLinks.start([])).not.toThrow();
      await bothWarnings.promise;
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  describe("connector link integration", () => {
    const pressed = (press: string) =>
      `${CONNECTOR_RETURN_SCHEME}://settings/connectors/gitlab?press=${press}`;
    const url = pressed("a1");
    const gitlab = { catalogueId: "gitlab", environmentId: null };

    /** One WebView's start: its own instances over the storage they share. */
    function startWebView(app: FakeApp) {
      const links = new MobileConnectorLinks(CONNECTOR_RETURN_SCHEME);
      const opened = vi.fn();
      links.onConnectorLink(opened);
      new MobileLinkLoginDeepLinks(app.plugin).start([links]);
      return opened;
    }

    it.each([false, true])(
      "opens one launch once, announced both ways with openFirst=%s, and nothing when a new WebView is told of it again",
      async (openFirst) => {
        const announce = async () => {
          const app = fakeApp(url);
          const opened = startWebView(app);
          if (openFirst) app.open(url);
          await app.launchRead;
          if (!openFirst) app.open(url);
          return { app, opened };
        };

        const first = await announce();
        const again = await announce();

        expect(first.opened.mock.calls).toEqual([[gitlab]]);
        expect(again.opened).not.toHaveBeenCalled();

        again.app.open(pressed("b2"));

        expect(again.opened.mock.calls).toEqual([[gitlab]]);
      },
    );

    it("opens a link nobody had listened for when the next WebView is told of it", async () => {
      const app = fakeApp(url);
      new MobileLinkLoginDeepLinks(app.plugin).start([
        new MobileConnectorLinks(CONNECTOR_RETURN_SCHEME),
      ]);
      await app.launchRead;

      const next = fakeApp(url);
      const opened = startWebView(next);
      await next.launchRead;

      expect(opened.mock.calls).toEqual([[gitlab]]);
    });

    it("keeps no URL of a link it handled", async () => {
      const app = fakeApp(url);
      startWebView(app);
      await app.launchRead;

      const stored = Object.values({ ...window.localStorage });

      expect(stored).toEqual([expect.stringMatching(/^[a-f0-9]{64} \d+$/)]);
    });
  });

  describe("other takers of an address", () => {
    it("opens Settings at Webhook for the press that launched the app, and not again when the page reloads", async () => {
      const launched =
        "traycer://settings/connectors/webhook?press=press-1&environment=env-1";
      const loadPage = async () => {
        const app = fakeApp(launched);
        const webhookLinks = new MobileWebhookLinks("traycer");
        const opened = vi.fn();
        webhookLinks.onOpened(opened);
        new MobileLinkLoginDeepLinks(app.plugin).start([webhookLinks]);
        await app.launchRead;
        return { app, opened };
      };

      const first = await loadPage();
      expect(first.opened).toHaveBeenCalledExactlyOnceWith({
        environmentId: "env-1",
      });

      const reloaded = await loadPage();
      expect(reloaded.opened).not.toHaveBeenCalled();

      reloaded.app.open("traycer://settings/connectors/webhook?press=press-2");
      expect(reloaded.opened).toHaveBeenCalledExactlyOnceWith({
        environmentId: null,
      });
    });

    it("offers it to each in order, with how it arrived, until one takes it", async () => {
      const launched = "traycer://fake/launched";
      const opened = "traycer://fake/opened";
      const app = fakeApp(launched);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const offers: Array<[string, string, string]> = [];
      const taker = (name: string, takes: boolean) => ({
        offer: (url: string, arrival: "launch" | "open"): boolean => {
          offers.push([name, url, arrival]);
          return takes;
        },
      });

      deepLinks.start([
        taker("first", false),
        taker("second", true),
        taker("third", true),
      ]);
      await app.launchRead;
      app.open(opened);

      expect(offers).toEqual([
        ["first", launched, "launch"],
        ["second", launched, "launch"],
        ["first", opened, "open"],
        ["second", opened, "open"],
      ]);
    });

    it("keeps a taken address from sign-in, and passes it one nobody took", async () => {
      const app = fakeApp(PAYLOAD);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const received: string[] = [];
      deepLinks.onLinkLoginCode((delivery) => received.push(delivery.code));

      deepLinks.start([{ offer: (url) => url === PAYLOAD }]);
      await app.launchRead;
      app.open(PAYLOAD);
      app.open("https://traycer.ai/link?code=22222-33333");

      expect(received).toEqual(["2222233333"]);
    });
  });

  describe("connector return integration", () => {
    it("holds a cold return until native registration succeeds", async () => {
      const url = connectorReturnUrl(0x35);
      const app = fakeApp(url);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      const registration = deferred<{ readonly registered: boolean }>();
      const hasReturnScheme = vi.fn(() => registration.promise);
      const received: unknown[] = [];

      deepLinks.start([returns]);
      const returned = returns.onConnectorReturn((delivery) =>
        received.push(delivery),
      );
      const checking = returns.checkRegistration({ hasReturnScheme });
      await app.launchRead;

      expect(returns.connectorReturnScheme).toBeNull();
      expect(received).toEqual([]);
      expect(hasReturnScheme).toHaveBeenCalledWith({
        scheme: CONNECTOR_RETURN_SCHEME,
      });

      registration.resolve({ registered: true });
      await checking;

      expect(returns.connectorReturnScheme).toBe(CONNECTOR_RETURN_SCHEME);
      expect(received).toEqual([connectorReturnDelivery(0x35)]);
      returned.dispose();
    });

    it.each([false, true])(
      "deduplicates cold launch and warm open with openFirst=%s",
      async (openFirst) => {
        const url = connectorReturnUrl(0x42);
        const app = fakeApp(url);
        const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
        const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
        await returns.checkRegistration({
          hasReturnScheme: async () => ({ registered: true }),
        });
        const received: unknown[] = [];
        const subscription = returns.onConnectorReturn((delivery) =>
          received.push(delivery),
        );

        deepLinks.start([returns]);
        if (openFirst) app.open(url);
        await app.launchRead;
        if (!openFirst) app.open(url);

        expect(received).toHaveLength(1);
        subscription.dispose();
      },
    );

    it("replays a captured return to a subscriber added after registration", async () => {
      const app = fakeApp(connectorReturnUrl(0x43));
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });

      deepLinks.start([returns]);
      await app.launchRead;
      const received: unknown[] = [];
      const subscription = returns.onConnectorReturn((delivery) =>
        received.push(delivery),
      );

      expect(received).toHaveLength(1);
      subscription.dispose();
    });

    it("allows a later phase receipt for the same attempt", async () => {
      const app = fakeApp(undefined);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const received: unknown[] = [];
      const subscription = returns.onConnectorReturn((delivery) =>
        received.push(delivery),
      );
      deepLinks.start([returns]);
      await app.launchRead;

      app.open(connectorReturnUrl(0x11));
      app.open(connectorReturnUrl(0x22));

      expect(received).toEqual([
        connectorReturnDelivery(0x11),
        connectorReturnDelivery(0x22),
      ]);
      subscription.dispose();
    });

    it("keeps one subscriber owner and does not let an old dispose clear the new owner", async () => {
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const first = vi.fn();
      const second = vi.fn();
      const oldOwner = returns.onConnectorReturn(first);
      const newOwner = returns.onConnectorReturn(second);

      oldOwner.dispose();
      returns.offer(connectorReturnUrl(0x13));

      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
      newOwner.dispose();
      returns.offer(connectorReturnUrl(0x14));
      expect(second).toHaveBeenCalledTimes(1);
    });

    it("refuses mismatched, missing, and failed native scheme registration", async () => {
      const mismatched = new MobileConnectorReturns({
        environment: "staging",
        returnScheme: "traycer",
      });
      await mismatched.checkRegistration({
        hasReturnScheme: vi.fn(async () => ({ registered: true })),
      });
      expect(mismatched.connectorReturnScheme).toBeNull();

      for (const registration of [
        async () => ({ registered: false }),
        async () => Promise.reject(new Error("native registration failed")),
      ]) {
        const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
        await returns.checkRegistration({ hasReturnScheme: registration });
        const receive = vi.fn();
        returns.onConnectorReturn(receive);
        expect(returns.connectorReturnScheme).toBeNull();
        expect(returns.offer(connectorReturnUrl(0x15))).toBe(false);
        expect(receive).not.toHaveBeenCalled();
      }

      const dev = new MobileConnectorReturns({
        environment: "dev",
        returnScheme: "traycer",
      });
      await dev.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      expect(dev.connectorReturnScheme).toBeNull();

      const production = new MobileConnectorReturns({
        environment: "production",
        returnScheme: "traycer",
      });
      const productionProbe = vi.fn(async () => ({ registered: true }));
      await production.checkRegistration({ hasReturnScheme: productionProbe });
      expect(productionProbe).toHaveBeenCalledWith({ scheme: "traycer" });
      expect(production.connectorReturnScheme).toBe("traycer");
    });

    it("keeps sign-in payloads separate and never logs a failed return payload", async () => {
      const app = fakeApp(undefined);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const connectorHandler = vi.fn(() => {
        throw new Error("private return payload");
      });
      const codeHandler = vi.fn();
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        returns.onConnectorReturn(connectorHandler);
        deepLinks.start([returns]);
        await app.launchRead;
        deepLinks.onLinkLoginCode(codeHandler);

        app.open(connectorReturnUrl(0x16));
        app.open("traycer://auth/callback");
        app.open(PAYLOAD);

        expect(connectorHandler).toHaveBeenCalledTimes(1);
        expect(codeHandler).toHaveBeenCalledWith(
          expect.objectContaining({ code: NORMALIZED }),
        );
        expect(warning.mock.calls).toEqual([
          ["[mobile] connector return handler failed"],
        ]);
      } finally {
        warning.mockRestore();
      }
    });

    it("routes Telegram settings, other connectors, Webhook and chat links to their own handlers", async () => {
      const app = fakeApp(
        `${CONNECTOR_RETURN_SCHEME}://settings/connectors/gitlab`,
      );
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const links = new MobileConnectorLinks(CONNECTOR_RETURN_SCHEME);
      const webhookLinks = new MobileWebhookLinks(CONNECTOR_RETURN_SCHEME);
      const linkHandler = vi.fn();
      const webhookHandler = vi.fn();
      const chatHandler = vi.fn();
      const appLinks = new MobileAppLinks(CONNECTOR_RETURN_SCHEME, chatHandler);
      const telegramHandler = vi.fn();
      const returnHandler = vi.fn();
      const codeHandler = vi.fn();
      links.onConnectorLink(linkHandler);
      appLinks.onConnectorAppLink(telegramHandler);
      webhookLinks.onOpened(webhookHandler);
      returns.onConnectorReturn(returnHandler);
      deepLinks.onLinkLoginCode(codeHandler);

      deepLinks.start([webhookLinks, appLinks, returns, links]);
      await app.launchRead;
      app.open(`${CONNECTOR_RETURN_SCHEME}://settings/connectors/slack`);
      app.open(`${CONNECTOR_RETURN_SCHEME}://settings/connectors/telegram`);
      app.open(`${CONNECTOR_RETURN_SCHEME}://settings/connectors/webhook`);
      app.open(
        `${CONNECTOR_RETURN_SCHEME}://open/550e8400-e29b-41d4-a716-446655440000/6ba7b810-9dad-41d1-80b4-00c04fd430c8/7c9e6679-7425-40de-944b-e07fc1f90ae7`,
      );

      expect(telegramHandler).toHaveBeenCalledExactlyOnceWith({
        kind: "telegram-settings",
      });
      expect(linkHandler.mock.calls).toEqual([
        [{ catalogueId: "gitlab", environmentId: null }],
        [{ catalogueId: "slack", environmentId: null }],
      ]);
      expect(webhookHandler).toHaveBeenCalledExactlyOnceWith({
        environmentId: null,
      });
      expect(chatHandler).toHaveBeenCalledExactlyOnceWith({
        kind: "chatLink",
        epicId: "550e8400-e29b-41d4-a716-446655440000",
        botChatId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
        chatId: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      });
      expect(returnHandler).not.toHaveBeenCalled();
      expect(codeHandler).not.toHaveBeenCalled();
    });

    it("hydrates digest history before releasing a fresh phase after restart", async () => {
      vi.useFakeTimers();
      const repeatedUrl = connectorReturnUrl(0x31);
      const firstReturns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await firstReturns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const firstWrite = deferred<void>();
      connectorHistory.write.mockImplementationOnce(
        async ({ history }: { readonly history: string }) => {
          connectorHistory.value = history;
          firstWrite.resolve();
        },
      );
      const firstReceive = vi.fn();
      firstReturns.onConnectorReturn(firstReceive);
      const firstApp = fakeApp(undefined);
      const firstDeepLinks = new MobileLinkLoginDeepLinks(firstApp.plugin);
      firstDeepLinks.start([firstReturns]);
      await firstApp.launchRead;
      firstApp.open(repeatedUrl);
      await firstWrite.promise;

      const persisted = connectorHistory.value;
      expect(persisted).toMatch(/^[a-f0-9]{64} \d{1,16}$/);
      expect(firstReceive).toHaveBeenCalledWith(connectorReturnDelivery(0x31));

      const historyRead = deferred<{ readonly history: string }>();
      const readStarted = deferred<void>();
      connectorHistory.read.mockImplementationOnce(() => {
        readStarted.resolve();
        return historyRead.promise;
      });
      const relaunchedApp = fakeApp(repeatedUrl);
      const relaunchedDeepLinks = new MobileLinkLoginDeepLinks(
        relaunchedApp.plugin,
      );
      const restartedReturns = new MobileConnectorReturns(
        CONNECTOR_RETURN_CONFIG,
      );
      const restartedReceive = vi.fn();
      restartedReturns.onConnectorReturn(restartedReceive);
      relaunchedDeepLinks.start([restartedReturns]);
      const registration = restartedReturns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      await readStarted.promise;
      relaunchedApp.open(repeatedUrl);
      const freshPhase = connectorReturnUrl(0x32);
      relaunchedApp.open(freshPhase);
      await relaunchedApp.launchRead;

      expect(restartedReceive).not.toHaveBeenCalled();
      historyRead.resolve({ history: persisted });
      await registration;

      expect(restartedReceive).toHaveBeenCalledTimes(1);
      expect(restartedReceive).toHaveBeenCalledWith(
        connectorReturnDelivery(0x32),
      );
    });

    it("does not persist capture without a successful subscriber delivery", async () => {
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const app = fakeApp(undefined);
      const deepLinks = new MobileLinkLoginDeepLinks(app.plugin);
      deepLinks.start([returns]);
      await app.launchRead;
      app.open(connectorReturnUrl(0x41));
      expect(connectorHistory.write).not.toHaveBeenCalled();

      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const subscription = returns.onConnectorReturn(() => {
          throw new Error("synthetic private proof");
        });

        expect(warning.mock.calls).toEqual([
          ["[mobile] connector return handler failed"],
        ]);
        expect(connectorHistory.write).not.toHaveBeenCalled();
        expect(connectorHistory.value).toBe("");
        subscription.dispose();
      } finally {
        warning.mockRestore();
      }
    });

    it("keeps read and write bridge failures in memory without logging their details", async () => {
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        connectorHistory.read.mockRejectedValueOnce(
          new Error("synthetic private read detail"),
        );
        const readFailureReturns = new MobileConnectorReturns(
          CONNECTOR_RETURN_CONFIG,
        );
        await readFailureReturns.checkRegistration({
          hasReturnScheme: async () => ({ registered: true }),
        });
        const readFailureReceive = vi.fn();
        readFailureReturns.onConnectorReturn(readFailureReceive);
        const readFailureUrl = connectorReturnUrl(0x51);
        readFailureReturns.offer(readFailureUrl);
        readFailureReturns.offer(readFailureUrl);

        expect(readFailureReceive).toHaveBeenCalledTimes(1);
        expect(readFailureReceive).toHaveBeenCalledWith(
          connectorReturnDelivery(0x51),
        );
        expect(connectorHistory.write).not.toHaveBeenCalled();

        const writeFailureReturns = new MobileConnectorReturns(
          CONNECTOR_RETURN_CONFIG,
        );
        await writeFailureReturns.checkRegistration({
          hasReturnScheme: async () => ({ registered: true }),
        });
        const writeFailureReceive = vi.fn();
        writeFailureReturns.onConnectorReturn(writeFailureReceive);
        const writeStarted = deferred<void>();
        const writeFailure = deferred<void>();
        connectorHistory.write.mockImplementationOnce(async () => {
          writeStarted.resolve();
          await writeFailure.promise;
          throw new Error("synthetic private write detail");
        });
        const writeFailureUrl = connectorReturnUrl(0x52);
        writeFailureReturns.offer(writeFailureUrl);
        await writeStarted.promise;
        writeFailureReturns.offer(writeFailureUrl);

        expect(writeFailureReceive).toHaveBeenCalledTimes(1);
        expect(writeFailureReceive).toHaveBeenCalledWith(
          connectorReturnDelivery(0x52),
        );
        const writeSettled = connectorHistory.write.mock.results[0];
        if (writeSettled?.type !== "return") {
          throw new Error("history write did not start");
        }
        writeFailure.resolve();
        await writeSettled.value.catch(() => undefined);
        writeFailureReturns.offer(writeFailureUrl);

        expect(writeFailureReceive).toHaveBeenCalledTimes(1);
        expect(connectorHistory.value).toBe("");
        expect(warning.mock.calls).toEqual([]);
      } finally {
        warning.mockRestore();
      }
    });

    it("expires persisted digests at 24 hours without advancing cleanup timers", async () => {
      vi.useFakeTimers();
      const now = Date.UTC(2026, 0, 1);
      vi.setSystemTime(now);
      const url = connectorReturnUrl(0x61);
      const firstReturns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await firstReturns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const firstReceive = vi.fn();
      firstReturns.onConnectorReturn(firstReceive);
      firstReturns.offer(url);
      expect(firstReceive).toHaveBeenCalledWith(connectorReturnDelivery(0x61));
      const [digest, expiresAtMs] = connectorHistory.value.split(" ");
      expect(connectorHistory.value.split(" ")).toHaveLength(2);
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      expect(expiresAtMs).toBe(String(now + 24 * 60 * 60 * 1000));

      const persistedHistory = connectorHistory.value;
      vi.setSystemTime(now + 24 * 60 * 60 * 1000);
      expect(connectorHistory.value).toBe(persistedHistory);
      const restartedReturns = new MobileConnectorReturns(
        CONNECTOR_RETURN_CONFIG,
      );
      await restartedReturns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const restartedReceive = vi.fn();
      restartedReturns.onConnectorReturn(restartedReceive);
      restartedReturns.offer(url);

      expect(restartedReceive).toHaveBeenCalledWith(
        connectorReturnDelivery(0x61),
      );
    });

    it("keeps suppressing a delivered link after the clock moves back, within the original 24 hour bound", async () => {
      vi.useFakeTimers();
      const historyMs = 24 * 60 * 60 * 1000;
      const now = Date.UTC(2026, 0, 1);
      vi.setSystemTime(now);
      const url = connectorReturnUrl(0x71);
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const receive = vi.fn();
      returns.onConnectorReturn(receive);
      returns.offer(url);
      const [digest] = connectorHistory.value.split(" ");
      const firstWrite = connectorHistory.write.mock.results[0];
      if (firstWrite?.type !== "return") {
        throw new Error("history write did not start");
      }
      await firstWrite.value;

      vi.setSystemTime(now - 60_000);
      returns.offer(url);
      expect(receive).toHaveBeenCalledTimes(1);

      // Another delivery prunes the history under the adjusted clock.
      returns.offer(connectorReturnUrl(0x72));
      expect(receive).toHaveBeenCalledTimes(2);
      const lines = connectorHistory.value.split("\n");
      expect(lines.map((line) => line.split(" ")[0])).toContain(digest);
      for (const line of lines) {
        expect(line).toMatch(/^[a-f0-9]{64} \d{1,16}$/);
        expect(Number(line.split(" ")[1])).toBeLessThanOrEqual(now + historyMs);
      }

      returns.offer(url);
      expect(receive).toHaveBeenCalledTimes(2);

      vi.setSystemTime(now + historyMs + 1);
      returns.offer(url);
      expect(receive).toHaveBeenCalledTimes(3);
      expect(receive).toHaveBeenLastCalledWith(connectorReturnDelivery(0x71));
    });

    it("persists a far-future delivery deadline clamped to 24 hours when the app is recreated", async () => {
      vi.useFakeTimers();
      const historyMs = 24 * 60 * 60 * 1000;
      const now = Date.UTC(2026, 0, 1);
      vi.setSystemTime(now);
      const url = connectorReturnUrl(0x73);
      const firstReturns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await firstReturns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      firstReturns.onConnectorReturn(vi.fn());
      firstReturns.offer(url);
      const [digest] = connectorHistory.value.split(" ");
      connectorHistory.value = `${digest} ${now + 30 * historyMs}`;

      const restartedReturns = new MobileConnectorReturns(
        CONNECTOR_RETURN_CONFIG,
      );
      await restartedReturns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      expect(connectorHistory.value).toBe(`${digest} ${now + historyMs}`);
      const restartedReceive = vi.fn();
      restartedReturns.onConnectorReturn(restartedReceive);
      restartedReturns.offer(url);
      expect(restartedReceive).not.toHaveBeenCalled();

      vi.setSystemTime(now + historyMs + 1);
      restartedReturns.offer(url);
      expect(restartedReceive).toHaveBeenCalledWith(
        connectorReturnDelivery(0x73),
      );
    });

    it("stores only digests and deadlines for at most 128 delivered links", async () => {
      vi.useFakeTimers();
      const returns = new MobileConnectorReturns(CONNECTOR_RETURN_CONFIG);
      await returns.checkRegistration({
        hasReturnScheme: async () => ({ registered: true }),
      });
      const receive = vi.fn();
      returns.onConnectorReturn(receive);
      const firstWriteStarted = deferred<void>();
      const releaseFirstWrite = deferred<void>();
      const finalWriteCompleted = deferred<void>();
      connectorHistory.write.mockImplementationOnce(
        async ({ history }: { readonly history: string }) => {
          firstWriteStarted.resolve();
          await releaseFirstWrite.promise;
          connectorHistory.value = history;
        },
      );
      connectorHistory.write.mockImplementationOnce(
        async ({ history }: { readonly history: string }) => {
          connectorHistory.value = history;
          finalWriteCompleted.resolve();
        },
      );

      for (let receiptByte = 0; receiptByte < 129; receiptByte += 1) {
        returns.offer(connectorReturnUrl(receiptByte));
        if (receiptByte === 0) await firstWriteStarted.promise;
      }
      releaseFirstWrite.resolve();
      await finalWriteCompleted.promise;

      const lines = connectorHistory.value.split("\n");
      expect(receive).toHaveBeenCalledTimes(129);
      expect(lines).toHaveLength(128);
      expect(lines.every((line) => /^[a-f0-9]{64} \d{1,16}$/.test(line))).toBe(
        true,
      );
    });
  });
});

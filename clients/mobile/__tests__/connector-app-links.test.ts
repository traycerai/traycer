import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import { MobileAppLinks } from "../src/app-links";

const SCHEME = "traycer-dev";
const TICKET = "ticket_0123456789-abcdef";
const OTHER_TICKET = "ticket_fedcba9876-543210";
const TICKET_URL = `${SCHEME}://connect/telegram/${TICKET}`;
const OTHER_TICKET_URL = `${SCHEME}://connect/telegram/${OTHER_TICKET}`;
const SETTINGS_URL = `${SCHEME}://settings/connectors/telegram`;
const DISCORD_SERVER_NAME = "Acme & Friends / Support";
const DISCORD_NEW_BOT_URL = `${SCHEME}://auth/callback?${new URLSearchParams({
  newBot: "discord",
  server: DISCORD_SERVER_NAME,
}).toString()}`;
const DISCORD_NEW_BOT_WITHOUT_SERVER_URL = `${SCHEME}://auth/callback?newBot=discord`;
const HOLD_MS = 10 * 60_000;

const TICKET_LINK: ConnectorAppLink = {
  kind: "telegram-ticket",
  ticket: TICKET,
};

function listen(links: MobileAppLinks): ConnectorAppLink[] {
  const received: ConnectorAppLink[] = [];
  links.onConnectorAppLink((link) => received.push(link));
  return received;
}

const noChat = (): void => {
  throw new Error("this is no chat link");
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MobileAppLinks, a place the website opens", () => {
  it("holds a link until someone listens and hands it over once", () => {
    const links = new MobileAppLinks(SCHEME, noChat);

    expect(links.offer(TICKET_URL, "open")).toBe(true);

    expect(listen(links)).toEqual([TICKET_LINK]);
    expect(listen(links)).toEqual([]);
  });

  it("opens the launch URL's ticket once across app restores, and again when it is pressed", () => {
    const first = new MobileAppLinks(SCHEME, noChat);
    const firstReceived = listen(first);
    expect(first.offer(TICKET_URL, "launch")).toBe(true);
    expect(firstReceived).toEqual([TICKET_LINK]);

    const restored = new MobileAppLinks(SCHEME, noChat);
    const received = listen(restored);
    expect(restored.offer(TICKET_URL, "launch")).toBe(true);
    expect(received).toEqual([]);

    expect(restored.offer(TICKET_URL, "open")).toBe(true);
    expect(received).toEqual([TICKET_LINK]);
  });

  it("keeps a signed-out cold launch ticket unrecorded until taken, then deduplicates restores", () => {
    const signedOut = new MobileAppLinks(SCHEME, noChat);
    expect(signedOut.offer(TICKET_URL, "launch")).toBe(true);
    expect(window.localStorage).toHaveLength(0);

    const signedIn = new MobileAppLinks(SCHEME, noChat);
    expect(signedIn.offer(TICKET_URL, "launch")).toBe(true);
    expect(window.localStorage).toHaveLength(0);

    expect(listen(signedIn)).toEqual([TICKET_LINK]);
    expect(window.localStorage).toHaveLength(1);

    const restored = new MobileAppLinks(SCHEME, noChat);
    const replayed = listen(restored);
    expect(restored.offer(TICKET_URL, "launch")).toBe(true);
    expect(replayed).toEqual([]);
  });

  it("delivers a held link at 10m - 1ms and drops it at 10m without writing localStorage", () => {
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);

    const alive = new MobileAppLinks(SCHEME, noChat);
    alive.offer(TICKET_URL, "launch");
    now += HOLD_MS - 1;
    expect(listen(alive)).toEqual([TICKET_LINK]);
    expect(window.localStorage).toHaveLength(1);

    window.localStorage.clear();
    const expired = new MobileAppLinks(SCHEME, noChat);
    expired.offer(TICKET_URL, "launch");
    now += HOLD_MS;
    expect(listen(expired)).toEqual([]);
    expect(window.localStorage).toHaveLength(0);
  });

  it("opens another ticket the app was launched with", () => {
    const first = new MobileAppLinks(SCHEME, noChat);
    listen(first);
    first.offer(TICKET_URL, "launch");
    const restored = new MobileAppLinks(SCHEME, noChat);
    const received = listen(restored);

    restored.offer(OTHER_TICKET_URL, "launch");

    expect(received).toEqual([
      { kind: "telegram-ticket", ticket: OTHER_TICKET },
    ]);
  });

  it.each([
    [DISCORD_NEW_BOT_URL, DISCORD_SERVER_NAME],
    [DISCORD_NEW_BOT_WITHOUT_SERVER_URL, null],
  ])(
    "hands a Discord new-bot link to the app with server %s",
    (url, server) => {
      const links = new MobileAppLinks(SCHEME, noChat);
      const received = listen(links);

      expect(links.offer(url, "open")).toBe(true);

      expect(received).toEqual([{ kind: "discord-new-bot", server }]);
    },
  );

  it("opens a Settings launch link once per session via sessionStorage, and every time on open", () => {
    const first = new MobileAppLinks(SCHEME, noChat);
    const firstReceived = listen(first);
    first.offer(SETTINGS_URL, "launch");
    expect(firstReceived).toEqual([{ kind: "telegram-settings" }]);
    expect(window.sessionStorage).toHaveLength(1);
    expect(window.localStorage).toHaveLength(0);

    const restored = new MobileAppLinks(SCHEME, noChat);
    const received = listen(restored);
    restored.offer(SETTINGS_URL, "launch");
    expect(received).toEqual([]);

    restored.offer(SETTINGS_URL, "open");
    restored.offer(SETTINGS_URL, "open");
    expect(received).toEqual([
      { kind: "telegram-settings" },
      { kind: "telegram-settings" },
    ]);
  });

  it("turns down an address that is not one of these", () => {
    const links = new MobileAppLinks(SCHEME, noChat);
    const received = listen(links);

    expect(links.offer(`${SCHEME}://auth/callback`, "open")).toBe(false);
    expect(links.offer(`other://connect/telegram/${TICKET}`, "open")).toBe(
      false,
    );
    expect(received).toEqual([]);
  });

  it("turns everything down while the app registered no scheme", () => {
    const links = new MobileAppLinks(null, noChat);

    expect(links.offer(TICKET_URL, "open")).toBe(false);
    expect(listen(links)).toEqual([]);
  });

  it("does not keep the ticket itself on the phone", () => {
    const links = new MobileAppLinks(SCHEME, noChat);
    listen(links);
    links.offer(TICKET_URL, "open");

    const stored = Object.values({ ...window.localStorage });
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(TICKET);
  });
});

import { beforeEach, describe, expect, it } from "vitest";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import { MobileConnectorAppLinks } from "../src/connector-app-links";

const SCHEME = "traycer-dev";
const TICKET = "ticket_0123456789-abcdef";
const OTHER_TICKET = "ticket_fedcba9876-543210";
const TICKET_URL = `${SCHEME}://connect/telegram/${TICKET}`;
const OTHER_TICKET_URL = `${SCHEME}://connect/telegram/${OTHER_TICKET}`;
const SETTINGS_URL = `${SCHEME}://settings/connectors/telegram`;

const TICKET_LINK: ConnectorAppLink = {
  kind: "telegram-ticket",
  ticket: TICKET,
};

function listen(links: MobileConnectorAppLinks): ConnectorAppLink[] {
  const received: ConnectorAppLink[] = [];
  links.onConnectorAppLink((link) => received.push(link));
  return received;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("MobileConnectorAppLinks", () => {
  it("holds a link until someone listens and hands it over once", () => {
    const links = new MobileConnectorAppLinks(SCHEME);

    expect(links.offer(TICKET_URL, false)).toBe(true);

    expect(listen(links)).toEqual([TICKET_LINK]);
    expect(listen(links)).toEqual([]);
  });

  it("opens the launch URL's ticket once across app restores, and again when it is pressed", () => {
    const first = new MobileConnectorAppLinks(SCHEME);
    const firstReceived = listen(first);
    expect(first.offer(TICKET_URL, true)).toBe(true);
    expect(firstReceived).toEqual([TICKET_LINK]);

    const restored = new MobileConnectorAppLinks(SCHEME);
    const received = listen(restored);
    expect(restored.offer(TICKET_URL, true)).toBe(true);
    expect(received).toEqual([]);

    expect(restored.offer(TICKET_URL, false)).toBe(true);
    expect(received).toEqual([TICKET_LINK]);
  });

  it("opens another ticket the app was launched with", () => {
    new MobileConnectorAppLinks(SCHEME).offer(TICKET_URL, true);
    const restored = new MobileConnectorAppLinks(SCHEME);
    const received = listen(restored);

    restored.offer(OTHER_TICKET_URL, true);

    expect(received).toEqual([
      { kind: "telegram-ticket", ticket: OTHER_TICKET },
    ]);
  });

  it("opens the Settings link every time", () => {
    const links = new MobileConnectorAppLinks(SCHEME);
    const received = listen(links);

    links.offer(SETTINGS_URL, true);
    links.offer(SETTINGS_URL, true);

    expect(received).toEqual([
      { kind: "telegram-settings" },
      { kind: "telegram-settings" },
    ]);
  });

  it("turns down an address that is not one of these", () => {
    const links = new MobileConnectorAppLinks(SCHEME);
    const received = listen(links);

    expect(links.offer(`${SCHEME}://auth/callback`, false)).toBe(false);
    expect(links.offer(`other://connect/telegram/${TICKET}`, false)).toBe(
      false,
    );
    expect(received).toEqual([]);
  });

  it("turns everything down while the app registered no scheme", () => {
    const links = new MobileConnectorAppLinks(null);

    expect(links.offer(TICKET_URL, false)).toBe(false);
    expect(listen(links)).toEqual([]);
  });

  it("does not keep the ticket itself on the phone", () => {
    new MobileConnectorAppLinks(SCHEME).offer(TICKET_URL, false);

    const stored = Object.values({ ...window.localStorage });
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain(TICKET);
  });
});

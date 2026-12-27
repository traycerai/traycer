import { describe, expect, it } from "vitest";
import {
  connectorAppLinkPath,
  parseConnectorAppLink,
  type ConnectorAppLink,
} from "@traycer/protocol/environment/connector-app-links";

const SCHEME = "traycer";
const TICKET = "ticket_0123456789-abcdef";

describe("connector app links", () => {
  it.each<ConnectorAppLink>([
    { kind: "telegram-ticket", ticket: TICKET },
    { kind: "telegram-settings" },
  ])("reads the $kind path back under the app's scheme", (link) => {
    expect(
      parseConnectorAppLink(
        `${SCHEME}://${connectorAppLinkPath(link)}`,
        SCHEME,
      ),
    ).toEqual(link);
  });

  it.each([
    {
      search: new URLSearchParams({
        newBot: "discord",
        server: "Acme & Friends / Support",
      }).toString(),
      server: "Acme & Friends / Support",
    },
    { search: "newBot=discord", server: null },
  ])(
    "reads a Discord new-bot link with server $server",
    ({ search, server }) => {
      expect(
        parseConnectorAppLink(`${SCHEME}://auth/callback?${search}`, SCHEME),
      ).toEqual({ kind: "discord-new-bot", server });
    },
  );

  it("accepts a Discord server name at 200 UTF-16 units", () => {
    const search = new URLSearchParams({
      newBot: "discord",
      server: "a".repeat(200),
    });

    expect(
      parseConnectorAppLink(
        `${SCHEME}://auth/callback?${search.toString()}`,
        SCHEME,
      ),
    ).toEqual({ kind: "discord-new-bot", server: "a".repeat(200) });
  });

  const ticketPath = connectorAppLinkPath({
    kind: "telegram-ticket",
    ticket: TICKET,
  });
  const settingsPath = connectorAppLinkPath({ kind: "telegram-settings" });

  it.each([
    ["no registered scheme", `${SCHEME}://${settingsPath}`, null],
    ["another scheme", `other://${settingsPath}`, SCHEME],
    [
      "a ticket of the wrong shape",
      `${SCHEME}://${connectorAppLinkPath({ kind: "telegram-ticket", ticket: "short" })}`,
      SCHEME,
    ],
    ["more after a ticket", `${SCHEME}://${ticketPath}/more`, SCHEME],
    ["more after the settings", `${SCHEME}://${settingsPath}?x=1`, SCHEME],
    [
      "a Discord link with another service",
      `${SCHEME}://auth/callback?newBot=slack`,
      SCHEME,
    ],
    [
      "a Discord link with an extra field",
      `${SCHEME}://auth/callback?newBot=discord&extra=1`,
      SCHEME,
    ],
    [
      "a Discord server over 200 UTF-16 units",
      `${SCHEME}://auth/callback?newBot=discord&server=${encodeURIComponent("a".repeat(201))}`,
      SCHEME,
    ],
  ])("answers null for %s", (_name, url, scheme) => {
    expect(parseConnectorAppLink(url, scheme)).toBeNull();
  });
});

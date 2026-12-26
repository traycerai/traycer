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
  ])("answers null for %s", (_name, url, scheme) => {
    expect(parseConnectorAppLink(url, scheme)).toBeNull();
  });
});

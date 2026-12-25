import { describe, expect, it } from "vitest";
import { parseConnectorLink } from "../connector-link";

const ENVIRONMENT_ID = "env_01M58F897MYSJ077J7VCBWSRW2";
const LINK = `traycer://connector/open?environment=${ENVIRONMENT_ID}&service=sentry`;

describe("parseConnectorLink", () => {
  it("reads a link to a service of an environment", () => {
    expect(parseConnectorLink(LINK, "traycer")).toEqual({
      kind: "connectorLink",
      environmentId: ENVIRONMENT_ID,
      catalogueId: "sentry",
    });
  });

  it.each([
    ["another scheme", LINK.replace("traycer://", "traycer-dev://")],
    ["a missing environment", "traycer://connector/open?service=sentry"],
    [
      "a missing service",
      `traycer://connector/open?environment=${ENVIRONMENT_ID}`,
    ],
    ["an empty environment", LINK.replace(ENVIRONMENT_ID, "")],
    ["an empty service", LINK.replace("=sentry", "=")],
    [
      "swapped parameters",
      `traycer://connector/open?service=sentry&environment=${ENVIRONMENT_ID}`,
    ],
    ["an extra parameter", `${LINK}&from=web`],
    ["a repeated service", `${LINK}&service=slack`],
    ["a fragment", `${LINK}#top`],
    ["a trailing slash", `${LINK}/`],
    ["a trailing newline", `${LINK}\n`],
    ["a trailing space", `${LINK} `],
    [
      "a lowercase environment id",
      LINK.replace(ENVIRONMENT_ID, ENVIRONMENT_ID.toLowerCase()),
    ],
    [
      "a short environment id",
      LINK.replace(ENVIRONMENT_ID, ENVIRONMENT_ID.slice(0, -1)),
    ],
    ["a percent-encoded id", LINK.replace("env_", "env%5F")],
    ["a connector return", "traycer://connector/return#fake-return"],
  ])("refuses %s", (_label, url) => {
    expect(parseConnectorLink(url, "traycer")).toBeNull();
  });
});

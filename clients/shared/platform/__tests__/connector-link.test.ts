import { describe, expect, it } from "vitest";
import { parseConnectorLink } from "../connector-link";

const link = (rest: string) => `traycer://settings/connectors/${rest}`;

describe("parseConnectorLink", () => {
  it("opens a connector in the environment the app has open", () => {
    expect(parseConnectorLink(link("gitlab"), "traycer")).toEqual({
      catalogueId: "gitlab",
      environmentId: null,
    });
  });

  it("opens a connector in the environment the link names", () => {
    expect(
      parseConnectorLink(link("gitlab?environment=env_A-1"), "traycer"),
    ).toEqual({ catalogueId: "gitlab", environmentId: "env_A-1" });
  });

  it.each([
    { rest: "gitlab?press=a1b2", environmentId: null },
    { rest: "gitlab?environment=env-a&press=a1b2", environmentId: "env-a" },
    { rest: "gitlab?press=a1b2&environment=env-a", environmentId: "env-a" },
  ])("reads $rest without its press", ({ rest, environmentId }) => {
    expect(parseConnectorLink(link(rest), "traycer")).toEqual({
      catalogueId: "gitlab",
      environmentId,
    });
  });

  it.each([
    {
      title: "another build's scheme",
      url: link("gitlab"),
      scheme: "traycer-dev",
    },
    {
      title: "a build with no scheme",
      url: "null://settings/connectors/gitlab",
      scheme: null,
    },
    {
      title: "another page",
      url: "traycer://settings/secrets/gitlab",
      scheme: "traycer",
    },
    { title: "no service", url: link(""), scheme: "traycer" },
    {
      title: "Webhook's own address",
      url: link("webhook?bot=a"),
      scheme: "traycer",
    },
    { title: "a service in capitals", url: link("GitLab"), scheme: "traycer" },
    {
      title: "a path under the service",
      url: link("gitlab/remove"),
      scheme: "traycer",
    },
    {
      title: "a service of 65 characters",
      url: link("a".repeat(65)),
      scheme: "traycer",
    },
    {
      title: "an empty environment",
      url: link("gitlab?environment="),
      scheme: "traycer",
    },
    {
      title: "an environment with a path",
      url: link("gitlab?environment=a%2Fb"),
      scheme: "traycer",
    },
    {
      title: "an environment of 129 characters",
      url: link(`gitlab?environment=${"a".repeat(129)}`),
      scheme: "traycer",
    },
  ])("ignores a link with $title", ({ url, scheme }) => {
    expect(parseConnectorLink(url, scheme)).toBeNull();
  });
});

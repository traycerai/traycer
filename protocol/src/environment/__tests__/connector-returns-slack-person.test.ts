import { describe, expect, it } from "vitest";
import {
  connectorReturnSelectionSchema,
  matchesConnectorReturnAuthorization,
} from "../connector-returns";

const INSTALL = {
  installKey: "00000000-0000-4000-8000-000000000001",
  ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
  credentialRevision: 3,
};
const SERVER_ID = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const SELECTION = {
  catalogueId: "slack",
  part: "person",
  offer: { tools: null, events: "connected" },
  actionSnapshot: { tools: null, install: INSTALL },
  serverId: null,
} as const;

describe("linking a person's own Slack account", () => {
  it("takes a connected workspace's selection", () => {
    expect(connectorReturnSelectionSchema.parse(SELECTION)).toEqual(SELECTION);
  });

  it.each([
    { name: "a server", change: { serverId: SERVER_ID } },
    {
      name: "no install",
      change: { actionSnapshot: { tools: null, install: null } },
    },
    {
      name: "events that are not connected",
      change: { offer: { tools: null, events: "disconnected" } },
    },
    { name: "another service", change: { catalogueId: "linear" } },
  ])("refuses $name", ({ change }) => {
    expect(
      connectorReturnSelectionSchema.safeParse({ ...SELECTION, ...change })
        .success,
    ).toBe(false);
  });

  it.each([
    { url: "https://slack.com/oauth/v2/authorize", allowed: true },
    { url: "https://slack.com/openid/connect/authorize", allowed: true },
    { url: "https://slack.com/openid/connect/token", allowed: false },
    {
      url: "https://slack.com.example.com/openid/connect/authorize",
      allowed: false,
    },
  ])("opens $url: $allowed", ({ url, allowed }) => {
    expect(matchesConnectorReturnAuthorization("slack", { url })).toBe(allowed);
  });
});

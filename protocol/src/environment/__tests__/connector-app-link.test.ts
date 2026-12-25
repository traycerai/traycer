import { describe, expect, it } from "vitest";
import {
  parseWebhookConnectorLink,
  webhookConnectorLink,
} from "../connector-app-link";

const ADDRESS = "traycer://settings/connectors/webhook";

describe("the address that opens Settings at Webhook", () => {
  it("reads back the press and environment it was built with", () => {
    const link = { press: "press-1", environmentId: "env a&b=c#d" };

    const url = webhookConnectorLink("traycer-staging", link);

    expect(
      url.startsWith("traycer-staging://settings/connectors/webhook?"),
    ).toBe(true);
    expect(parseWebhookConnectorLink(url, "traycer-staging")).toEqual(link);
  });

  it("reads the bare address as naming neither", () => {
    expect(parseWebhookConnectorLink(ADDRESS, "traycer")).toEqual({
      press: null,
      environmentId: null,
    });
  });

  it.each([
    "traycer-dev://settings/connectors/webhook?press=a",
    `${ADDRESS}/`,
    `${ADDRESS}/add?press=a`,
    "traycer://settings/connectors/Webhook",
    `${ADDRESS}#a`,
    `${ADDRESS}?environment=a#b`,
    `${ADDRESS}?press=a&bot=b`,
    `${ADDRESS}?press=a&press=b`,
    `${ADDRESS}?environment=a&environment=b`,
    `${ADDRESS}?press=`,
    `${ADDRESS}?press=a%20b`,
    `${ADDRESS}?press=${"a".repeat(65)}`,
    `${ADDRESS}?environment=`,
    `${ADDRESS}?environment=${"a".repeat(257)}`,
  ])("does not take %s", (url) => {
    expect(parseWebhookConnectorLink(url, "traycer")).toBeNull();
  });
});

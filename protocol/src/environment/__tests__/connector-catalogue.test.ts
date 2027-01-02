import { describe, expect, it } from "vitest";
import { CONNECTOR_PROVIDER_IDS } from "../connector-bindings";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_CATALOGUE_PROVIDERS,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  connectorCatalogueProvider,
  connectorOffered,
} from "../connector-catalogue";

describe("connector catalogue provider mapping", () => {
  it("maps every provider to one unique catalogue id across both catalogues", () => {
    const catalogueIds = CONNECTOR_CATALOGUE.map((entry) => entry.id);
    const serviceOnlyIds = CONNECTOR_SERVICE_ONLY_CATALOGUE.map(
      (entry) => entry.id,
    );
    const allIds = [...catalogueIds, ...serviceOnlyIds];

    expect(new Set(catalogueIds).size).toBe(catalogueIds.length);
    expect(new Set(serviceOnlyIds).size).toBe(serviceOnlyIds.length);
    expect(serviceOnlyIds.filter((id) => catalogueIds.includes(id))).toEqual(
      [],
    );
    expect(new Set(allIds).size).toBe(allIds.length);

    for (const provider of CONNECTOR_PROVIDER_IDS) {
      const providerCatalogueIds = allIds.filter(
        (id) => connectorCatalogueProvider(id) === provider,
      );
      expect(providerCatalogueIds).toHaveLength(1);
    }

    for (const catalogueId of Object.keys(CONNECTOR_CATALOGUE_PROVIDERS)) {
      expect(allIds).toContain(catalogueId);
    }
  });

  it("does not offer Canva while its sign-in rejects the return address", () => {
    const ids = [
      ...CONNECTOR_CATALOGUE,
      ...CONNECTOR_SERVICE_ONLY_CATALOGUE,
    ].map((entry) => entry.id);
    expect(ids).not.toContain("canva");
  });

  it("keeps closed services in the catalogue for existing connections", () => {
    expect(
      CONNECTOR_CATALOGUE.filter(({ id }) => !connectorOffered(id))
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["circleci", "figma", "intercom", "pagerduty"]);
    expect(connectorCatalogueProvider("pagerduty")).toBe("pagerduty");
  });

  it("offers Dropbox with its registered OAuth client", () => {
    expect(
      CONNECTOR_CATALOGUE.find(({ id }) => id === "dropbox"),
    ).toMatchObject({
      url: "https://mcp.dropbox.com/mcp",
      signIn: "browser_fixed_client",
    });
    expect(connectorOffered("dropbox")).toBe(true);
  });

  it("keeps Telegram, webhook and Traycer scoped to bots", () => {
    const botScopedIds = CONNECTOR_SERVICE_ONLY_CATALOGUE.filter(
      (entry) => entry.connectScope === "bot",
    ).map((entry) => entry.id);

    expect(botScopedIds).toEqual(["telegram", "webhook", "traycer"]);
  });

  it("gives each service-only entry its category, and Traycer none", () => {
    expect(
      Object.fromEntries(
        CONNECTOR_SERVICE_ONLY_CATALOGUE.map(({ id, category }) => [
          id,
          category,
        ]),
      ),
    ).toEqual({
      discord: "Productivity",
      teams: "Productivity",
      telegram: "Productivity",
      webhook: "Development",
      traycer: null,
    });
  });
});

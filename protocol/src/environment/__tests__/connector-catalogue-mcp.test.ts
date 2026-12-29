import { describe, expect, it } from "vitest";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
  canonicalizeMcpEndpointUrl,
  connectorCatalogueIdForProvider,
  mcpCatalogueEntryForName,
  mcpCatalogueEntryForUrl,
} from "../connector-catalogue";

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

const byteSizedUrl = (byteLength: number): string =>
  `https://x.test/${"a".repeat(byteLength - "https://x.test/".length)}`;

describe("MCP connector catalogue matching", () => {
  it.each([
    ["short ASCII", "https://mcp.example.com/sse"],
    ["55-byte URL", byteSizedUrl(55)],
    ["56-byte URL", byteSizedUrl(56)],
    ["64-byte URL", byteSizedUrl(64)],
    ["multi-block URL", byteSizedUrl(137)],
    ["UTF-8 URL", "https://mcp.example.com/naïve/東京"],
  ])("hashes the %s canonical URL with SHA-256", async (_label, rawUrl) => {
    const endpoint = canonicalizeMcpEndpointUrl(rawUrl);
    expect(endpoint).not.toBeNull();
    if (endpoint === null) throw new Error("Expected a valid MCP URL");

    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(endpoint.canonicalUrl),
    );
    expect(endpoint.endpointHash).toBe(hex(new Uint8Array(digest)));
  });

  it("preserves path case while normalizing the origin and removing URL details", () => {
    const upper = canonicalizeMcpEndpointUrl("https://MCP.Example.com/v1/A");
    const lower = canonicalizeMcpEndpointUrl("https://mcp.example.com/v1/a");
    expect(upper?.canonicalUrl).toBe("https://mcp.example.com/v1/A");
    expect(lower?.canonicalUrl).toBe("https://mcp.example.com/v1/a");
    expect(upper?.endpointHash).not.toBe(lower?.endpointHash);

    expect(
      canonicalizeMcpEndpointUrl(
        "https://user:pw@MCP.Example.com/sse/?v=2#frag",
      ),
    ).toMatchObject({
      canonicalUrl: "https://mcp.example.com/sse",
      hostname: "mcp.example.com",
    });
  });

  it("accepts only HTTP(S) endpoints", () => {
    expect(canonicalizeMcpEndpointUrl("file:///tmp/server")).toBeNull();
    expect(canonicalizeMcpEndpointUrl("ftp://mcp.example.com/sse")).toBeNull();
  });

  it("matches MCP catalogue names and URLs, excluding service-only entries", () => {
    for (const entry of CONNECTOR_CATALOGUE) {
      expect(mcpCatalogueEntryForName(entry.id)).toEqual(entry);
      expect(mcpCatalogueEntryForName(entry.name)).toEqual(entry);
      expect(mcpCatalogueEntryForUrl(entry.url)).toEqual(entry);
    }
    for (const entry of CONNECTOR_SERVICE_ONLY_CATALOGUE) {
      expect(mcpCatalogueEntryForName(entry.id)).toBeNull();
    }
    expect(
      CONNECTOR_SERVICE_ONLY_CATALOGUE.map((entry) => entry.id).sort(),
    ).toEqual(["discord", "teams", "telegram", "traycer", "webhook"]);
  });

  it("keeps a connection at a service's former address with the service", () => {
    const atlassian = mcpCatalogueEntryForName("atlassian");
    expect(atlassian?.url).toBe("https://mcp.atlassian.com/v2/mcp");
    expect(mcpCatalogueEntryForUrl("https://mcp.atlassian.com/v1/mcp/")).toBe(
      atlassian,
    );
    expect(mcpCatalogueEntryForUrl("https://mcp.atlassian.com/v3/mcp")).toBe(
      null,
    );
  });

  it("maps the Jira provider to its Atlassian catalogue entry", () => {
    expect(connectorCatalogueIdForProvider("jira")).toBe("atlassian");
  });
});

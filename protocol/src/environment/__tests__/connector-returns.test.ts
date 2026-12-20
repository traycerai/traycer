import { describe, expect, it } from "vitest";
import {
  connectorReturnCapabilitiesSchema,
  connectorReturnEnvelopeReaderSchema,
  connectorReturnEnvelopeSchema,
  connectorReturnErrorReaderSchema,
  connectorReturnPrepareBodySchema,
  connectorReturnRelaunchBodySchema,
  connectorReturnRedeemBodySchema,
  connectorReturnSelectionSchema,
  connectorReturnStartBodySchema,
  matchesConnectorReturnAuthorization,
} from "../connector-returns";

const ATTEMPT_ID = "550e8400-e29b-41d4-a716-446655440000";
const PHASE_ID = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
const SERVER_ID = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const PROOF = "A".repeat(43);
const SELECTION_VERSION = "a".repeat(64);
const SNAPSHOT = { tools: null, install: null } as const;

const baseSelection = {
  catalogueId: "linear",
  part: "events",
  offer: { tools: null, events: "disconnected" },
  actionSnapshot: SNAPSHOT,
  serverId: null,
} as const;

function envelope(result: unknown) {
  return {
    attemptId: ATTEMPT_ID,
    phaseId: PHASE_ID,
    expiresAtMs: 1_800_000_000_000,
    result,
  };
}

describe("connector return wire schemas", () => {
  it("requires strict prepare and start writes, including the nested action snapshot", () => {
    const prepare = {
      attemptId: ATTEMPT_ID,
      challenge: PROOF,
      scheme: "traycer-staging",
      purpose: "install",
      selection: baseSelection,
    };
    expect(connectorReturnPrepareBodySchema.parse(prepare)).toEqual(prepare);
    expect(
      connectorReturnPrepareBodySchema.safeParse({ ...prepare, userId: "x" })
        .success,
    ).toBe(false);
    expect(
      connectorReturnPrepareBodySchema.safeParse({
        ...prepare,
        selection: {
          ...baseSelection,
          actionSnapshot: { ...SNAPSHOT, credential: "secret" },
        },
      }).success,
    ).toBe(false);

    const start = { attemptId: ATTEMPT_ID, verifier: PROOF };
    expect(connectorReturnStartBodySchema.parse(start)).toEqual(start);
    expect(
      connectorReturnStartBodySchema.safeParse({ ...start, replay: true })
        .success,
    ).toBe(false);
    expect(
      connectorReturnStartBodySchema.safeParse({
        ...start,
        verifier: `${"A".repeat(42)}B`,
      }).success,
    ).toBe(false);
  });

  it("requires a lowercase selection version only for direct GitHub events or person", () => {
    const github = {
      ...baseSelection,
      catalogueId: "github",
      selectionVersion: SELECTION_VERSION,
    };
    expect(connectorReturnSelectionSchema.safeParse(github).success).toBe(true);
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...github,
        selectionVersion: SELECTION_VERSION.toUpperCase(),
      }).success,
    ).toBe(false);
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...baseSelection,
        selectionVersion: SELECTION_VERSION,
      }).success,
    ).toBe(false);
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...github,
        part: "person",
        offer: { tools: null, events: null },
      }).success,
    ).toBe(true);

    const tools = {
      catalogueId: "github",
      part: "tools",
      offer: { tools: "disconnected", events: null },
      actionSnapshot: {
        tools: { serverId: SERVER_ID, updatedAt: "2026-12-20T00:00:00.000Z" },
        install: null,
      },
      serverId: SERVER_ID,
    } as const;
    expect(connectorReturnSelectionSchema.safeParse(tools).success).toBe(true);
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...tools,
        selectionVersion: SELECTION_VERSION,
      }).success,
    ).toBe(false);
  });

  it("keeps capabilities closed to unknown write providers", () => {
    expect(
      connectorReturnCapabilitiesSchema.safeParse({
        version: 1,
        providers: ["slack", "mcp"],
        fixedMcpCatalogueIds: ["github"],
      }).success,
    ).toBe(true);
    expect(
      connectorReturnCapabilitiesSchema.safeParse({
        version: 1,
        providers: ["future-provider"],
        fixedMcpCatalogueIds: [],
      }).success,
    ).toBe(false);
  });

  it("strictly validates receipt, code, preview and relaunch proof shapes", () => {
    const receipt = {
      verifier: PROOF,
      proof: { kind: "receipt", receipt: PROOF },
    };
    expect(connectorReturnRedeemBodySchema.safeParse(receipt).success).toBe(
      true,
    );
    expect(
      connectorReturnRedeemBodySchema.safeParse({
        verifier: PROOF,
        proof: { kind: "code", code: "01234567", phaseId: PHASE_ID },
      }).success,
    ).toBe(true);
    expect(
      connectorReturnRedeemBodySchema.safeParse({
        verifier: PROOF,
        proof: { kind: "code", code: "01234567" },
      }).success,
    ).toBe(false);
    const relaunch = { verifier: PROOF, phaseId: PHASE_ID };
    expect(connectorReturnRelaunchBodySchema.parse(relaunch)).toEqual(relaunch);
    expect(
      connectorReturnRelaunchBodySchema.safeParse({ ...relaunch, code: "x" })
        .success,
    ).toBe(false);

    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({ kind: "preview", workspaceLabel: null }),
      ).success,
    ).toBe(true);
    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({ kind: "preview", workspaceLabel: "Workspace", code: "raw" }),
      ).success,
    ).toBe(false);
  });

  it("projects additive nested response fields at every level, preserving status", () => {
    const source = envelope({
      kind: "choose-site",
      sites: [
        {
          cloudId: "cloud-1",
          name: "Example",
          url: "https://example.atlassian.net",
          providerData: { raw: "private" },
        },
      ],
      futureResult: true,
    });
    expect(
      connectorReturnEnvelopeReaderSchema.parse({
        ...source,
        futureEnvelope: true,
      }),
    ).toEqual(
      envelope({
        kind: "choose-site",
        sites: [
          {
            cloudId: "cloud-1",
            name: "Example",
            url: "https://example.atlassian.net",
          },
        ],
      }),
    );
    expect(
      connectorReturnEnvelopeReaderSchema.parse(
        envelope({ kind: "awaiting_approval", future: "ignored" }),
      ).result,
    ).toEqual({ kind: "awaiting_approval" });
    expect(
      connectorReturnErrorReaderSchema.parse({
        statusCode: 409,
        error: "private remote copy",
        code: "revision_conflict",
        reason: "selection_changed",
        internal: true,
      }),
    ).toEqual({
      statusCode: 409,
      code: "revision_conflict",
      reason: "selection_changed",
    });
  });

  it("projects committed connector stamps and keeps GitHub linkage separate", () => {
    const snapshot = {
      tools: null,
      install: {
        installKey: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
        ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
        credentialRevision: 3,
      },
    };
    const source = envelope({
      kind: "connected",
      actionSnapshot: { ...snapshot, futureStamp: true },
      githubLink: {
        linkId: "link-1",
        ownershipGeneration: "1b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
        revision: 7,
        vendorAccountId: "private",
      },
      futureResult: true,
    });
    expect(connectorReturnEnvelopeSchema.safeParse(source).success).toBe(false);
    expect(connectorReturnEnvelopeReaderSchema.parse(source)).toEqual(
      envelope({
        kind: "connected",
        actionSnapshot: snapshot,
        githubLink: {
          linkId: "link-1",
          ownershipGeneration: "1b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
          revision: 7,
        },
      }),
    );
    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({
          kind: "connected",
          actionSnapshot: snapshot,
          githubLink: null,
        }),
      ).success,
    ).toBe(true);
    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({
          kind: "connected",
          actionSnapshot: snapshot,
          githubLink: {
            linkId: "link-1",
            ownershipGeneration: "1b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
            revision: 7,
          },
        }),
      ).success,
    ).toBe(true);
  });
});

describe("connector return authorization destinations", () => {
  it("matches fixed provider origins and paths, including Teams tenants", () => {
    expect(
      matchesConnectorReturnAuthorization("teams", {
        url: "https://login.microsoftonline.com/organizations/v2.0/adminconsent",
      }),
    ).toBe(true);
    expect(
      matchesConnectorReturnAuthorization("teams", {
        url: "https://login.microsoftonline.com/01234567-89ab-cdef-0123-456789abcdef/oauth2/v2.0/authorize",
      }),
    ).toBe(true);
    expect(
      matchesConnectorReturnAuthorization("teams", {
        url: "https://login.microsoftonline.com.attacker.test/organizations/v2.0/adminconsent",
      }),
    ).toBe(false);
    expect(
      matchesConnectorReturnAuthorization("slack", {
        url: "https://slack.com/oauth/v2/authorize#fragment",
      }),
    ).toBe(false);
  });

  it("binds MCP to the independently supplied endpoint origin and path", () => {
    const result = {
      url: "https://mcp.example.test/oauth/authorize?client_id=app",
      authorizationEndpoint: "https://mcp.example.test/oauth/authorize",
    };
    expect(matchesConnectorReturnAuthorization("mcp", result)).toBe(true);
    expect(
      matchesConnectorReturnAuthorization("mcp", {
        url: result.url,
        authorizationEndpoint: "https://other.example.test/oauth/authorize",
      }),
    ).toBe(false);
    expect(
      matchesConnectorReturnAuthorization("mcp", {
        url: result.url,
        authorizationEndpoint: "https://mcp.example.test/oauth/other",
      }),
    ).toBe(false);
    expect(
      matchesConnectorReturnAuthorization("mcp", {
        url: result.url,
      }),
    ).toBe(false);
    expect(
      matchesConnectorReturnAuthorization("linear", {
        url: "https://linear.app/oauth/authorize",
        authorizationEndpoint: "https://linear.app/oauth/authorize",
      }),
    ).toBe(false);
  });
});

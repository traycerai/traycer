import { describe, expect, it } from "vitest";
import {
  connectorReturnCapabilitiesReaderSchema,
  connectorReturnCapabilitiesSchema,
  connectorReturnChooseBodySchema,
  connectorReturnEnvelopeReaderSchema,
  connectorReturnEnvelopeSchema,
  connectorReturnErrorReaderSchema,
  connectorReturnOutcomeAnswerReaderSchema,
  connectorReturnOutcomeAnswerSchema,
  connectorReturnPrepareBodySchema,
  connectorReturnProjectsCancelAnswerReaderSchema,
  connectorReturnProjectsCancelAnswerSchema,
  connectorReturnRelaunchBodySchema,
  connectorReturnReceiveAnswerReaderSchema,
  connectorReturnReceiveAnswerSchema,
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
const LINK_ID = "3d9f1d7e-2bd3-4fe0-a2bb-baa594c0f4b3";
const GENERATION = "1b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b";
const INSTALL_KEY = `github:${"b".repeat(64)}`;

const baseSelection = {
  catalogueId: "linear",
  part: "events",
  offer: { tools: null, events: "disconnected" },
  actionSnapshot: SNAPSHOT,
  serverId: null,
} as const;

const githubSelection = {
  catalogueId: "github",
  part: "events",
  offer: { tools: null, events: "disconnected" },
  actionSnapshot: SNAPSHOT,
  serverId: null,
  selectionVersion: SELECTION_VERSION,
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

  it("takes a link id only on a GitHub events selection", () => {
    const github = {
      catalogueId: "github",
      part: "events",
      offer: { tools: null, events: "connected" },
      actionSnapshot: SNAPSHOT,
      serverId: null,
      selectionVersion: SELECTION_VERSION,
      githubLinkId: LINK_ID,
    } as const;

    expect(connectorReturnSelectionSchema.parse(github)).toEqual(github);
    for (const refused of [
      { ...github, part: "person" },
      { ...github, githubLinkId: "not-a-link" },
      { ...baseSelection, githubLinkId: LINK_ID },
    ]) {
      expect(connectorReturnSelectionSchema.safeParse(refused).success).toBe(
        false,
      );
    }
  });

  it.each([
    ["connect", { trip: "connect" }],
    ["install", { trip: "install", accountLogin: "acme" }],
    ["switch", { trip: "switch" }],
    ["look", { trip: "look", accountId: "41" }],
  ])("takes the %s trip on a GitHub events selection", (_name, trip) => {
    const selection = { ...githubSelection, github: trip };

    expect(connectorReturnSelectionSchema.parse(selection)).toEqual(selection);
  });

  it.each([
    [
      "a look that names no account",
      { ...githubSelection, github: { trip: "look" } },
    ],
    [
      "a trip on the person part",
      { ...githubSelection, part: "person", github: { trip: "switch" } },
    ],
    [
      "a trip beside a link id",
      {
        ...githubSelection,
        githubLinkId: LINK_ID,
        github: { trip: "install" },
      },
    ],
    [
      "a trip for another service",
      { ...baseSelection, github: { trip: "connect" } },
    ],
  ])("refuses %s", (_name, selection) => {
    expect(connectorReturnSelectionSchema.safeParse(selection).success).toBe(
      false,
    );
  });

  it("requires GitHub selections to be exactly events or person with a lowercase version, an events offer and no tools or install", () => {
    const valid = githubSelection;
    for (const part of ["events", "person"] as const) {
      expect(
        connectorReturnSelectionSchema.safeParse({ ...valid, part }).success,
      ).toBe(true);
    }
    const refusedGithub = [
      { ...valid, part: "tools" },
      { ...valid, part: "combined" },
      { ...valid, serverId: SERVER_ID },
      { ...valid, offer: { tools: "disconnected", events: "disconnected" } },
      { ...valid, offer: { tools: null, events: null } },
      {
        ...valid,
        actionSnapshot: {
          tools: { serverId: SERVER_ID, updatedAt: "2026-12-20T00:00:00.000Z" },
          install: null,
        },
      },
      {
        ...valid,
        actionSnapshot: {
          tools: null,
          install: {
            installKey: "00000000-0000-4000-8000-000000000001",
            ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
            credentialRevision: 3,
          },
        },
      },
      {
        catalogueId: valid.catalogueId,
        part: valid.part,
        offer: valid.offer,
        actionSnapshot: valid.actionSnapshot,
        serverId: valid.serverId,
      },
      { ...valid, selectionVersion: SELECTION_VERSION.toUpperCase() },
      { ...valid, selectionVersion: SELECTION_VERSION.slice(1) },
    ];
    for (const selection of refusedGithub) {
      expect(connectorReturnSelectionSchema.safeParse(selection).success).toBe(
        false,
      );
    }
  });

  it("refuses a selection version or a person part on any other catalogue", () => {
    expect(
      connectorReturnSelectionSchema.safeParse(baseSelection).success,
    ).toBe(true);
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...baseSelection,
        selectionVersion: SELECTION_VERSION,
      }).success,
    ).toBe(false);
    expect(
      connectorReturnSelectionSchema.safeParse({
        ...baseSelection,
        part: "person",
      }).success,
    ).toBe(false);
  });

  it("ties the prepare purpose to the selection part", () => {
    const prepare = {
      attemptId: ATTEMPT_ID,
      challenge: PROOF,
      scheme: null,
    };
    const github = {
      catalogueId: "github",
      offer: { tools: null, events: "connected" },
      actionSnapshot: SNAPSHOT,
      serverId: null,
      selectionVersion: SELECTION_VERSION,
    } as const;
    const events = { ...github, part: "events" } as const;
    const person = { ...github, part: "person" } as const;
    expect(
      connectorReturnPrepareBodySchema.safeParse({
        ...prepare,
        purpose: "install",
        selection: events,
      }).success,
    ).toBe(true);
    expect(
      connectorReturnPrepareBodySchema.safeParse({
        ...prepare,
        purpose: "person-link",
        selection: person,
      }).success,
    ).toBe(true);
    for (const refused of [
      { purpose: "install", selection: person },
      { purpose: "person-link", selection: events },
      { purpose: "tools", selection: events },
      { purpose: "tools", selection: person },
    ] as const) {
      expect(
        connectorReturnPrepareBodySchema.safeParse({ ...prepare, ...refused })
          .success,
      ).toBe(false);
    }
    expect(
      connectorReturnPrepareBodySchema.safeParse({
        ...prepare,
        purpose: "person-link",
        selection: baseSelection,
      }).success,
    ).toBe(false);
  });

  it("keeps capabilities closed to unknown write providers and never lists GitHub as a fixed MCP client", () => {
    expect(
      connectorReturnCapabilitiesSchema.safeParse({
        version: 1,
        providers: ["slack", "github", "mcp"],
        fixedMcpCatalogueIds: ["asana"],
      }).success,
    ).toBe(true);
    expect(
      connectorReturnCapabilitiesSchema.safeParse({
        version: 1,
        providers: ["slack", "mcp"],
        fixedMcpCatalogueIds: ["github"],
      }).success,
    ).toBe(false);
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

  it("projects committed direct stamps and strips additive fields at every level", () => {
    const snapshot = {
      tools: null,
      install: {
        installKey: "00000000-0000-4000-8000-000000000001",
        ownershipGeneration: "9b2f5c1e-3a4d-4e6f-8a7b-1c2d3e4f5a6b",
        credentialRevision: 3,
      },
    };
    const source = envelope({
      kind: "connected",
      actionSnapshot: { ...snapshot, futureStamp: true },
      githubLink: null,
      futureResult: true,
    });
    expect(connectorReturnEnvelopeSchema.safeParse(source).success).toBe(false);
    expect(connectorReturnEnvelopeReaderSchema.parse(source)).toEqual(
      envelope({
        kind: "connected",
        actionSnapshot: snapshot,
        githubLink: null,
      }),
    );
  });

  it("carries a GitHub connection only as a committed link with a null snapshot", () => {
    const link = {
      linkId: LINK_ID,
      ownershipGeneration: GENERATION,
      revision: 7,
      installKey: INSTALL_KEY,
    };
    const connected = envelope({
      kind: "connected",
      actionSnapshot: SNAPSHOT,
      githubLink: link,
    });
    expect(connectorReturnEnvelopeSchema.parse(connected)).toEqual(connected);
    expect(
      connectorReturnEnvelopeReaderSchema.parse(
        envelope({
          kind: "connected",
          actionSnapshot: { ...SNAPSHOT, future: 1 },
          githubLink: {
            ...link,
            kind: "connected",
            vendorAccountId: "private",
          },
          futureResult: true,
        }),
      ),
    ).toEqual(connected);
    for (const refusedLink of [
      { ...link, kind: "connected" },
      { ...link, vendorAccountId: "private" },
      { ...link, linkId: "link-1" },
      { ...link, ownershipGeneration: "generation-1" },
      { ...link, revision: 0 },
      { ...link, revision: -1 },
      { ...link, revision: 1.5 },
      { ...link, installKey: "00000000-0000-4000-8000-000000000001" },
      { ...link, installKey: `github:${"B".repeat(64)}` },
      { ...link, installKey: `github:${"b".repeat(63)}` },
      { ...link, installKey: null },
    ]) {
      expect(
        connectorReturnEnvelopeSchema.safeParse(
          envelope({
            kind: "connected",
            actionSnapshot: SNAPSHOT,
            githubLink: refusedLink,
          }),
        ).success,
      ).toBe(false);
    }
    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({
          kind: "connected",
          actionSnapshot: {
            tools: null,
            install: {
              installKey: "00000000-0000-4000-8000-000000000001",
              ownershipGeneration: GENERATION,
              credentialRevision: 3,
            },
          },
          githubLink: link,
        }),
      ).success,
    ).toBe(false);
  });

  it("carries the account list and the Switch question to the app", () => {
    const list = envelope({ kind: "github-accounts" });
    const loss = {
      accounts: ["acme"],
      partial: [{ accountLogin: "acme-labs", lost: 2, total: 3 }],
      requests: ["globex"],
      recognition: true,
    };
    const question = envelope({
      kind: "github-switch",
      from: "samlee",
      to: "sam-work",
      loss,
    });
    for (const written of [list, question]) {
      expect(connectorReturnEnvelopeSchema.parse(written)).toEqual(written);
    }
    const additive = envelope({
      kind: "github-switch",
      from: "samlee",
      to: "sam-work",
      loss: {
        ...loss,
        partial: [{ ...loss.partial[0], futurePartFact: true }],
        futureLossFact: true,
      },
      futureResult: true,
    });
    expect(connectorReturnEnvelopeSchema.safeParse(additive).success).toBe(
      false,
    );
    expect(connectorReturnEnvelopeReaderSchema.parse(additive)).toEqual(
      question,
    );
  });

  it("accepts only the approved GitHub choices", () => {
    const base = { verifier: PROOF, phaseId: PHASE_ID };
    for (const choice of [
      { kind: "github", installationId: "42" },
      { kind: "github-another" },
      { kind: "github-switch" },
      { kind: "jira", cloudId: "cloud-1" },
    ]) {
      expect(
        connectorReturnChooseBodySchema.safeParse({ ...base, choice }).success,
      ).toBe(true);
    }
    for (const choice of [
      { kind: "github", installationId: "" },
      { kind: "github-another", installationId: "42" },
      { kind: "github-switch", installationId: "42" },
      { kind: "github", accountLogin: "traycerai" },
      { kind: "slack" },
    ]) {
      expect(
        connectorReturnChooseBodySchema.safeParse({ ...base, choice }).success,
      ).toBe(false);
    }
  });
});

describe("connector return with a second approval", () => {
  const tools = {
    serverId: SERVER_ID,
    updatedAt: "2026-12-23T00:00:00.000Z",
  };
  const toolsSelection = {
    catalogueId: "atlassian",
    part: "tools",
    offer: { tools: "disconnected", events: "disconnected" },
    actionSnapshot: { tools, install: null },
    serverId: SERVER_ID,
    continueTo: "events",
  } as const;
  const next = {
    attemptId: ATTEMPT_ID,
    provider: "jira",
    selection: {
      ...baseSelection,
      catalogueId: "atlassian",
      offer: { tools: "connected", events: "awaiting_approval" },
    },
  } as const;
  const connected = {
    kind: "connected",
    actionSnapshot: { tools, install: null },
    githubLink: null,
  } as const;

  it("reads the capability as absent when the server is older or says something unknown", () => {
    const older = {
      version: 1,
      providers: ["mcp"],
      fixedMcpCatalogueIds: [],
    } as const;
    expect(connectorReturnCapabilitiesSchema.parse(older)).toEqual(older);
    for (const continuesToEvents of [undefined, false, "later", { v: 2 }]) {
      expect(
        connectorReturnCapabilitiesReaderSchema.parse({
          ...older,
          continuesToEvents,
        }),
      ).toEqual(older);
    }
    expect(
      connectorReturnCapabilitiesReaderSchema.parse({
        ...older,
        continuesToEvents: true,
      }).continuesToEvents,
    ).toBe(true);
  });

  it("reads whether the start takes a bot, and nothing else in its place", () => {
    const older = {
      version: 1,
      providers: ["gitlab"],
      fixedMcpCatalogueIds: [],
    } as const;
    for (const startsForBot of [undefined, false, "later"]) {
      expect(
        connectorReturnCapabilitiesReaderSchema.parse({
          ...older,
          startsForBot,
        }),
      ).toEqual(older);
    }
    expect(
      connectorReturnCapabilitiesReaderSchema.parse({
        ...older,
        startsForBot: true,
      }),
    ).toEqual({ ...older, startsForBot: true });
  });

  it("takes on a start the bot Connect was begun from, by its whole key", () => {
    const bot = {
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "chat-1",
    };
    const start = { attemptId: ATTEMPT_ID, verifier: PROOF, forBot: bot };

    expect(connectorReturnStartBodySchema.parse(start)).toEqual(start);
    expect(
      connectorReturnStartBodySchema.safeParse({
        ...start,
        forBot: { taskId: "task-1", botChatId: "chat-1" },
      }).success,
    ).toBe(false);
  });

  it("prepares a second approval only from the tools of a service that still needs its events", () => {
    const accepts = (selection: unknown, purpose: string) =>
      connectorReturnPrepareBodySchema.safeParse({
        attemptId: ATTEMPT_ID,
        challenge: PROOF,
        scheme: null,
        purpose,
        selection,
      }).success;
    const offering = (catalogueId: string | null, events: string | null) => ({
      ...toolsSelection,
      catalogueId,
      offer: { tools: "disconnected", events },
    });
    for (const catalogueId of ["linear", "gitlab", "atlassian"]) {
      expect(accepts(offering(catalogueId, "disconnected"), "tools")).toBe(
        true,
      );
      expect(accepts(offering(catalogueId, "awaiting_approval"), "tools")).toBe(
        true,
      );
    }
    expect(accepts(offering("sentry", "disconnected"), "tools")).toBe(true);
    const { continueTo, ...withoutContinuation } = toolsSelection;
    expect(accepts(withoutContinuation, "tools")).toBe(true);
    for (const refused of [
      offering("sentry", "awaiting_approval"),
      offering("linear", "connected"),
      offering("linear", null),
      offering("notion", "disconnected"),
      offering(null, "disconnected"),
      { ...toolsSelection, continueTo: "tools" },
    ])
      expect(accepts(refused, "tools")).toBe(false);
    expect(accepts({ ...baseSelection, continueTo }, "install")).toBe(false);
  });

  it("still reads a stored selection whose events moved on after it was prepared", () => {
    for (const events of ["awaiting_approval", "connected"]) {
      const stored = {
        ...toolsSelection,
        catalogueId: "sentry",
        offer: { tools: "disconnected", events },
      };
      expect(connectorReturnSelectionSchema.parse(stored)).toEqual(stored);
    }
  });

  it("carries the second attempt beside the committed tools, and still reads an answer without it", () => {
    const answer = envelope({ ...connected, next });
    expect(connectorReturnEnvelopeSchema.parse(answer)).toEqual(answer);
    expect(
      connectorReturnEnvelopeReaderSchema.parse(
        envelope({
          ...connected,
          next: {
            ...next,
            receipt: PROOF,
            selection: {
              ...next.selection,
              later: true,
              offer: { ...next.selection.offer, later: true },
            },
          },
        }),
      ),
    ).toEqual(answer);
    expect(connectorReturnEnvelopeSchema.parse(envelope(connected))).toEqual(
      envelope(connected),
    );
  });

  it("refuses to write a malformed second attempt and drops it when reading", () => {
    for (const malformed of [
      { ...next, attemptId: "attempt-2" },
      { ...next, provider: "slack" },
      { ...next, provider: "linear" },
      { ...next, selection: toolsSelection },
      { ...next, selection: { ...next.selection, serverId: SERVER_ID } },
      null,
    ]) {
      const answer = envelope({ ...connected, next: malformed });
      expect(connectorReturnEnvelopeSchema.safeParse(answer).success).toBe(
        false,
      );
      expect(connectorReturnEnvelopeReaderSchema.parse(answer)).toEqual(
        envelope(connected),
      );
    }
    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({ ...connected, actionSnapshot: SNAPSHOT, next }),
      ).success,
    ).toBe(false);
  });
});

describe("connector return GitHub refusal labels", () => {
  const refusal = (extra: Record<string, unknown>) =>
    envelope({ kind: "refused", reason: null, ...extra });

  it("allows a label only on the refusal code it explains", () => {
    for (const accepted of [
      { code: "github_identity_mismatch", linkedLogin: "traycer-ai" },
      { code: "github_owner_required", accountLogin: "traycerai" },
      { code: "github_identity_mismatch" },
      { code: "github_owner_required" },
      { code: "connector_access_denied" },
    ]) {
      expect(
        connectorReturnEnvelopeSchema.safeParse(refusal(accepted)).success,
      ).toBe(true);
    }
    for (const refused of [
      { code: "github_owner_required", linkedLogin: "traycerai" },
      { code: "github_identity_mismatch", accountLogin: "traycerai" },
      { code: "connector_access_denied", linkedLogin: "traycerai" },
      { code: "connector_access_denied", accountLogin: "traycerai" },
    ]) {
      expect(
        connectorReturnEnvelopeSchema.safeParse(refusal(refused)).success,
      ).toBe(false);
    }
  });

  it.each([
    ["github_linked_not_owner", ["linkedLogin", "accountLogin"]],
    ["github_linked_other_account", ["linkedLogin", "accountLogin"]],
    ["github_linked_no_access", ["linkedLogin", "accountLogin"]],
    ["github_no_access", ["signedInLogin", "accountLogin"]],
  ])("lets %s carry only its own names", (code, carried) => {
    const names = {
      linkedLogin: "main-user",
      signedInLogin: "other-user",
      accountLogin: "traycerai",
    };
    const own = Object.fromEntries(
      Object.entries(names).filter(([name]) => carried.includes(name)),
    );

    expect(
      connectorReturnEnvelopeSchema.safeParse(refusal({ code, ...own }))
        .success,
    ).toBe(true);
    expect(
      connectorReturnEnvelopeSchema.safeParse(refusal({ code, ...names }))
        .success,
    ).toBe(false);
    expect(
      connectorReturnEnvelopeReaderSchema.parse(refusal({ code, ...names }))
        .result,
    ).toEqual({ kind: "refused", code, reason: null, ...own });
  });

  it("accepts only a GitHub login as a label", () => {
    const code = "github_identity_mismatch";
    for (const login of ["a", "traycerai", "traycer-ai", "a".repeat(39)]) {
      expect(
        connectorReturnEnvelopeSchema.safeParse(
          refusal({ code, linkedLogin: login }),
        ).success,
      ).toBe(true);
    }
    for (const login of [
      "",
      "a".repeat(40),
      "-traycer",
      "has space",
      "traycer_ai",
      "https://github.com/traycerai",
      "traycerai\n",
    ]) {
      expect(
        connectorReturnEnvelopeSchema.safeParse(
          refusal({ code, linkedLogin: login }),
        ).success,
      ).toBe(false);
    }
  });

  it("drops a misplaced or invalid label when reading and keeps the refusal", () => {
    expect(
      connectorReturnEnvelopeReaderSchema.parse(
        refusal({
          code: "github_identity_mismatch",
          linkedLogin: "traycer-ai",
          accountLogin: "traycerai",
        }),
      ).result,
    ).toEqual({
      kind: "refused",
      code: "github_identity_mismatch",
      reason: null,
      linkedLogin: "traycer-ai",
    });
    for (const misplaced of [
      { code: "github_owner_required", linkedLogin: "traycerai" },
      { code: "connector_access_denied", accountLogin: "traycerai" },
      { code: "github_identity_mismatch", linkedLogin: "https://github.com/x" },
      { code: "github_owner_required", accountLogin: "a".repeat(40) },
    ]) {
      expect(
        connectorReturnEnvelopeReaderSchema.parse(refusal(misplaced)).result,
      ).toEqual({
        kind: "refused",
        code: misplaced.code,
        reason: null,
      });
    }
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
        url: "https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?prompt=select_account",
      }),
    ).toBe(true);
    expect(
      matchesConnectorReturnAuthorization("teams", {
        url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      }),
    ).toBe(false);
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

  it("matches a Sentry organization's own install page, for Sentry alone", () => {
    const url = "https://acme.sentry.io/sentry-apps/traycer/external-install/";

    expect(matchesConnectorReturnAuthorization("sentry", { url })).toBe(true);
    expect(
      matchesConnectorReturnAuthorization("sentry", {
        url: "https://acme.sentry.io/oauth/authorize/",
      }),
    ).toBe(false);
    expect(matchesConnectorReturnAuthorization("slack", { url })).toBe(false);
  });

  it("matches GitHub's authorize and installation paths and nothing else", () => {
    for (const url of [
      "https://github.com/login/oauth/authorize?client_id=app&state=opaque",
      "https://github.com/apps/traycer/installations/new",
      "https://github.com/apps/traycer/installations/new?state=opaque",
      "https://github.com/apps/traycer/installations/new/permissions",
    ]) {
      expect(matchesConnectorReturnAuthorization("github", { url })).toBe(true);
    }
    for (const url of [
      "https://github.com/apps/traycer/installations/new/extra",
      "https://github.com/apps/traycer/installations/new/permissions/extra",
      "https://github.com/login/oauth/authorize/",
      "https://github.com/login/oauth/access_token",
      "https://github.com.attacker.test/apps/traycer/installations/new",
      "https://gist.github.com/login/oauth/authorize",
      "https://user:secret@github.com/login/oauth/authorize",
      "https://github.com/login/oauth/authorize#state",
      "http://github.com/login/oauth/authorize",
    ]) {
      expect(matchesConnectorReturnAuthorization("github", { url })).toBe(
        false,
      );
    }
    expect(
      matchesConnectorReturnAuthorization("github", {
        url: "https://github.com/login/oauth/authorize",
        authorizationEndpoint: "https://github.com/login/oauth/authorize",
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

describe("connector return for bots' own Teams apps", () => {
  const teams = {
    ...baseSelection,
    catalogueId: "teams",
    teamsApproval: "full",
  } as const;

  it("names an approval only on a Teams events selection", () => {
    for (const teamsApproval of ["full", "submit", "sign_in"]) {
      const selection = { ...teams, teamsApproval };
      expect(connectorReturnSelectionSchema.parse(selection)).toEqual(
        selection,
      );
    }
    const fromARow = { ...teams, botAddress: "bot-address" };
    expect(connectorReturnSelectionSchema.parse(fromARow)).toEqual(fromARow);
    for (const refused of [
      { ...teams, teamsApproval: "each" },
      { ...teams, teamsApproval: undefined, botAddress: "bot-address" },
      { ...teams, catalogueId: "linear" },
      {
        ...teams,
        part: "tools",
        offer: { tools: "disconnected", events: "disconnected" },
        actionSnapshot: {
          tools: {
            serverId: SERVER_ID,
            updatedAt: "2026-12-23T00:00:00.000Z",
          },
          install: null,
        },
        serverId: SERVER_ID,
      },
    ])
      expect(connectorReturnSelectionSchema.safeParse(refused).success).toBe(
        false,
      );
  });

  it("reads the capability as absent when the server is older or says something unknown", () => {
    const older = {
      version: 1,
      providers: ["teams"],
      fixedMcpCatalogueIds: [],
    };
    for (const teamsOwnApps of [undefined, false, { v: 2 }])
      expect(
        connectorReturnCapabilitiesReaderSchema.parse({
          ...older,
          teamsOwnApps,
        }).teamsOwnApps,
      ).toBeUndefined();
    expect(
      connectorReturnCapabilitiesReaderSchema.parse({
        ...older,
        teamsOwnApps: true,
      }).teamsOwnApps,
    ).toBe(true);
  });
});

describe("connector return that an admin still has to approve", () => {
  const returned = {
    kind: "return",
    scheme: "traycer",
    attemptId: ATTEMPT_ID,
    receipt: PROOF,
    code: "ABCD1234",
    expiresAtMs: 1_800_000_000_000,
    copied: false,
  };

  it("says so only as false, which the lenient reader keeps and any other value it drops", () => {
    const waiting = { ...returned, approved: false };
    expect(connectorReturnReceiveAnswerSchema.parse(waiting)).toEqual(waiting);
    expect(connectorReturnReceiveAnswerReaderSchema.parse(waiting)).toEqual(
      waiting,
    );
    for (const approved of [true, "no"]) {
      const answer = { ...returned, approved };
      expect(connectorReturnReceiveAnswerSchema.safeParse(answer).success).toBe(
        false,
      );
      expect(
        connectorReturnReceiveAnswerReaderSchema.parse(answer),
      ).toStrictEqual({ ...returned, approved: undefined });
    }
  });
});

describe("connector return admin approval link", () => {
  const refusal = { kind: "refused", code: "service_permission", reason: null };

  it("accepts only an https link, and the reader drops only a bad one", () => {
    const linked = envelope({
      ...refusal,
      approvalUrl: "https://slack.com/admin/approve",
    });
    expect(connectorReturnEnvelopeSchema.parse(linked)).toEqual(linked);
    expect(connectorReturnEnvelopeReaderSchema.parse(linked)).toEqual(linked);

    const insecure = envelope({
      ...refusal,
      approvalUrl: "http://slack.com/admin/approve",
    });
    expect(connectorReturnEnvelopeSchema.safeParse(insecure).success).toBe(
      false,
    );
    expect(connectorReturnEnvelopeReaderSchema.parse(insecure)).toEqual(
      envelope(refusal),
    );
  });
});

describe("the accounts of a refused sign-in", () => {
  const refusal = {
    kind: "refused",
    code: "connector_account_mismatch",
    reason: null,
  };

  it.each([{ signedIn: "globex", connected: "acme" }, { signedIn: "globex" }])(
    "names %o to the app",
    (accounts) => {
      const named = envelope({ ...refusal, accounts });
      expect(connectorReturnEnvelopeSchema.parse(named)).toEqual(named);
      expect(connectorReturnEnvelopeReaderSchema.parse(named)).toEqual(named);
    },
  );

  it("never names only the account that the bots use", () => {
    const half = envelope({ ...refusal, accounts: { connected: "acme" } });
    expect(connectorReturnEnvelopeSchema.safeParse(half).success).toBe(false);
    expect(connectorReturnEnvelopeReaderSchema.parse(half)).toEqual(
      envelope(refusal),
    );
  });
});

describe("connector return browser answers", () => {
  const names = {
    workspaceLabel: "Acme Labs",
    environmentName: "Personal",
    botName: "Juno",
    connectorName: "Acme tools",
    catalogueId: "slack",
  };
  const retry = { scheme: "traycer", attemptId: ATTEMPT_ID };
  const refusedExtras = {
    reason: "admin_approval",
    cause: "service_permission",
    reference: "7F3A-91C2",
    approvalUrl: "https://slack.com/admin/approve",
    accounts: { signedIn: "globex", connected: "acme" },
    retry,
    adminMessage: true,
  };

  it.each([
    [
      "a receipt",
      {
        kind: "return",
        scheme: null,
        attemptId: ATTEMPT_ID,
        receipt: PROOF,
        code: "01234567",
        expiresAtMs: 1_800_000_000_000,
        copied: false,
      },
      { ...names, retry },
    ],
    [
      "a project choice",
      {
        kind: "choose-projects",
        attemptId: ATTEMPT_ID,
        projects: { items: [{ id: "1", name: "Web" }], more: false },
        expiresAtMs: 1_800_000_000_000,
      },
      { ...names, retry },
    ],
    [
      "a refusal",
      { kind: "refused", code: "access_denied" },
      { ...names, ...refusedExtras },
    ],
  ])("reads %s with or without the new fields", (_name, answer, extras) => {
    for (const written of [answer, { ...answer, ...extras }]) {
      expect(connectorReturnReceiveAnswerSchema.parse(written)).toEqual(
        written,
      );
      expect(connectorReturnReceiveAnswerReaderSchema.parse(written)).toEqual(
        written,
      );
    }
  });

  it.each([
    ["workspaceLabel", ""],
    ["cause", "a_later_cause"],
    ["reason", "Not A Key"],
    ["reference", "7f3a-91c2"],
    ["approvalUrl", "http://slack.com/admin/approve"],
    ["retry", { scheme: null, attemptId: ATTEMPT_ID }],
    ["adminMessage", false],
  ])("drops a bad %s and keeps the answer", (field, value) => {
    const answer = { kind: "refused", code: "access_denied" };
    const bad = { ...answer, [field]: value };
    expect(connectorReturnReceiveAnswerSchema.safeParse(bad).success).toBe(
      false,
    );
    expect(connectorReturnReceiveAnswerReaderSchema.parse(bad)).toStrictEqual({
      ...answer,
      [field]: undefined,
    });
  });

  it("reads a project choice whose list GitLab could not give", () => {
    const answer = {
      kind: "choose-projects",
      attemptId: ATTEMPT_ID,
      projects: null,
      expiresAtMs: 1_800_000_000_000,
    };

    expect(connectorReturnReceiveAnswerSchema.parse(answer)).toEqual(answer);
    expect(connectorReturnReceiveAnswerReaderSchema.parse(answer)).toEqual(
      answer,
    );
  });

  it("reads a project choice with everything the page shows", () => {
    const group = { id: "9", name: "acme/payments", count: 4, selected: true };
    const answer = {
      kind: "choose-projects",
      attemptId: ATTEMPT_ID,
      projects: { items: [], more: false },
      account: "sam-acme",
      groups: [group],
      all: false,
      selected: ["1"],
      loses: ["acme/old"],
      expiresAtMs: 1_800_000_000_000,
    };
    const newer = { ...answer, groups: [{ ...group, extra: true }] };

    expect(connectorReturnReceiveAnswerSchema.parse(answer)).toEqual(answer);
    expect(connectorReturnReceiveAnswerSchema.safeParse(newer).success).toBe(
      false,
    );
    expect(connectorReturnReceiveAnswerReaderSchema.parse(newer)).toEqual(
      answer,
    );
  });

  it("answers a cancel, with or without the way back to the app", () => {
    for (const answer of [
      { kind: "cancelled" },
      { kind: "cancelled", retry },
    ]) {
      expect(connectorReturnProjectsCancelAnswerSchema.parse(answer)).toEqual(
        answer,
      );
    }
    const newer = { kind: "cancelled", retry, extra: true };
    expect(
      connectorReturnProjectsCancelAnswerSchema.safeParse(newer).success,
    ).toBe(false);
    expect(
      connectorReturnProjectsCancelAnswerReaderSchema.parse(newer),
    ).toEqual({ kind: "cancelled", retry });
  });

  it("reads how an attempt stands, and keeps it past a bad optional field", () => {
    const connected = {
      kind: "connected",
      workspaceLabel: "Acme Labs",
      botName: "Juno",
    };
    expect(connectorReturnOutcomeAnswerSchema.parse(connected)).toEqual(
      connected,
    );
    const refused = { kind: "refused", code: "access_denied" };
    const cancelled = { kind: "cancelled" };
    for (const written of [
      { kind: "unknown" },
      cancelled,
      { ...cancelled, retry, adminMessage: true },
      refused,
      { ...refused, ...refusedExtras },
    ]) {
      expect(connectorReturnOutcomeAnswerSchema.parse(written)).toEqual(
        written,
      );
    }
    const bad = { ...refused, reference: "nope" };
    expect(connectorReturnOutcomeAnswerSchema.safeParse(bad).success).toBe(
      false,
    );
    expect(connectorReturnOutcomeAnswerReaderSchema.parse(bad)).toStrictEqual({
      ...refused,
      reference: undefined,
    });
  });

  it("reads a request to an owner with or without the account and its link", () => {
    for (const written of [
      { kind: "awaiting_approval" },
      { kind: "awaiting_approval", accountLogin: null, ownerLink: null },
      {
        kind: "awaiting_approval",
        accountLogin: "globex",
        ownerLink: "https://traycer.ai/connect/github/acme-team/globex",
      },
    ]) {
      expect(connectorReturnOutcomeAnswerSchema.parse(written)).toEqual(
        written,
      );
      expect(connectorReturnOutcomeAnswerReaderSchema.parse(written)).toEqual(
        written,
      );
    }
    const bad = {
      kind: "awaiting_approval",
      accountLogin: "",
      ownerLink: "http://traycer.ai/connect/github/acme-team/globex",
    };
    expect(connectorReturnOutcomeAnswerSchema.safeParse(bad).success).toBe(
      false,
    );
    expect(connectorReturnOutcomeAnswerReaderSchema.parse(bad)).toStrictEqual({
      kind: "awaiting_approval",
      accountLogin: undefined,
      ownerLink: undefined,
    });
  });

  it.each(["github-accounts", "github-switch"])(
    "reads %s as how an attempt stands",
    (kind) => {
      expect(connectorReturnOutcomeAnswerSchema.parse({ kind })).toEqual({
        kind,
      });
    },
  );
});

describe("connector return organization choice", () => {
  const acme = { id: "org-1", name: "Acme", slug: "acme" };
  const choice = {
    kind: "choose-organization",
    state: PROOF,
    organizations: [acme],
    expiresAtMs: 1_800_000_000_000,
  };

  it("offers at least one organization", () => {
    for (const schema of [
      connectorReturnReceiveAnswerSchema,
      connectorReturnReceiveAnswerReaderSchema,
    ]) {
      expect(schema.parse(choice)).toEqual(choice);
      expect(schema.safeParse({ ...choice, organizations: [] }).success).toBe(
        false,
      );
    }
  });
});

describe("connector return organization label", () => {
  it.each([
    ["waiting", { kind: "waiting" }],
    ["refused", { kind: "refused", code: "sentry_not_member", reason: null }],
  ])("is optional on a %s attempt", (_kind, result) => {
    for (const written of [
      envelope(result),
      envelope({ ...result, workspaceLabel: "Acme" }),
    ]) {
      expect(connectorReturnEnvelopeSchema.parse(written)).toEqual(written);
      expect(connectorReturnEnvelopeReaderSchema.parse(written)).toEqual(
        written,
      );
    }
  });
});

describe("approval link with a token in its fragment", () => {
  const tokenLink = "https://traycer.ai/sentry/approve#tok_abc123";

  it("is kept on refusal envelopes and browser answers, while authorize stays fragment-free", () => {
    const refusalEnvelope = envelope({
      kind: "refused",
      code: "sentry_admin_required",
      reason: null,
      approvalUrl: tokenLink,
    });
    expect(connectorReturnEnvelopeSchema.parse(refusalEnvelope)).toEqual(
      refusalEnvelope,
    );
    expect(connectorReturnEnvelopeReaderSchema.parse(refusalEnvelope)).toEqual(
      refusalEnvelope,
    );

    const refusalAnswer = {
      kind: "refused",
      code: "sentry_admin_required",
      approvalUrl: tokenLink,
    };
    for (const schema of [
      connectorReturnReceiveAnswerSchema,
      connectorReturnReceiveAnswerReaderSchema,
      connectorReturnOutcomeAnswerSchema,
      connectorReturnOutcomeAnswerReaderSchema,
    ]) {
      expect(schema.parse(refusalAnswer)).toEqual(refusalAnswer);
    }

    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({
          kind: "authorize",
          url: "https://sentry.io/oauth/authorize/#frag",
        }),
      ).success,
    ).toBe(false);
  });

  it.each([
    "http://traycer.ai/sentry/approve#tok_abc123",
    "https://user@traycer.ai/sentry/approve#tok_abc123",
    "https://traycer.ai/sentry/approve#tok bad",
    "https://traycer.ai/sentry/approve#tok\\bad",
  ])("refuses and drops an unsafe approval link %s", (badUrl) => {
    const refusal = {
      kind: "refused",
      code: "sentry_admin_required",
      reason: null,
    };
    expect(
      connectorReturnEnvelopeSchema.safeParse(
        envelope({ ...refusal, approvalUrl: badUrl }),
      ).success,
    ).toBe(false);
    expect(
      connectorReturnEnvelopeReaderSchema.parse(
        envelope({ ...refusal, approvalUrl: badUrl }),
      ),
    ).toEqual(envelope(refusal));

    const answer = { kind: "refused", code: "sentry_admin_required" };
    expect(
      connectorReturnReceiveAnswerSchema.safeParse({
        ...answer,
        approvalUrl: badUrl,
      }).success,
    ).toBe(false);
    expect(
      connectorReturnReceiveAnswerReaderSchema.parse({
        ...answer,
        approvalUrl: badUrl,
      }),
    ).toStrictEqual({ ...answer, approvalUrl: undefined });
  });
});

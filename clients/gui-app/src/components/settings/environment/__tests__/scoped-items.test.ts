import { describe, expect, it } from "vitest";
import type {
  ConnectorInventory,
  ConnectorScopeChange,
  SettingPreviewRequest,
  SettingPreviewResult,
} from "@traycer/protocol/environment/environment-settings";
import type { EnvironmentVersion } from "@traycer/protocol/environment/directory";
import type { StatusRequest } from "@traycer/protocol/environment/environment-operations";
import { connectorChange, validateItemPreview } from "../scoped-item-intent";

const OWNER = { kind: "team" as const, teamId: "team-acme" };
const DEFAULT_ID = "env_00000000000000000000000001";
const PRODUCTION_ID = "env_00000000000000000000000002";
const OTHER_ID = "env_00000000000000000000000003";

function version(
  environmentId: string,
  directoryRevision: string,
): EnvironmentVersion {
  return {
    owner: OWNER,
    environmentId,
    generation: "3",
    directoryRevision,
    rosterRevision: "4",
    audienceRevision: "2",
    accessRevision: "9",
  };
}

const DEFAULT = version(DEFAULT_ID, "8");
const ACTOR = {
  personId: "person-editor",
  seatId: "seat-editor",
  actingAs: DEFAULT_ID,
};

const OPERATION: StatusRequest = {
  operationId: "scope-operation",
  fingerprint: "scope-fingerprint",
  actor: ACTOR,
};

const REQUEST: SettingPreviewRequest = {
  kind: "secret",
  key: "CI_TOKEN",
  os: "any",
  itemRevision: "11",
  operation: {
    ...OPERATION,
    target: DEFAULT,
  },
  scope: { kind: "includingFuture" },
  action: "share",
};

const RESULT: SettingPreviewResult = {
  previewRef: "preview-current",
  preview: {
    operation: REQUEST.operation,
    source: {
      sourceId: "secret-source",
      version: "11",
      scopeGeneration: "6",
      kind: "secret",
      scope: { kind: "includingFuture" },
    },
    before: [],
    after: [],
    previousScope: null,
    capabilities: ["shareWithFuture"],
    conflicts: [],
    inverseOf: null,
  },
};

function inventory(overrides: Partial<ConnectorInventory>): ConnectorInventory {
  return {
    owner: OWNER,
    directoryRevision: "8",
    environmentId: DEFAULT_ID,
    capabilities: ["shareInto"],
    destinations: [
      {
        environmentId: DEFAULT_ID,
        name: "Default",
        capabilities: ["shareInto"],
      },
      {
        environmentId: PRODUCTION_ID,
        name: "Production",
        capabilities: ["shareInto"],
      },
    ],
    installations: [
      {
        installationId: "installation-chat",
        installationGeneration: "2",
        scopeGeneration: "6",
        provider: "chat",
        name: "Chat",
        accountLabel: "Acme Chat",
        originEnvironmentId: DEFAULT_ID,
        capabilities: ["shareWithFuture"],
        scope: "includingFuture",
        usedIn: [
          {
            environmentId: DEFAULT_ID,
            name: "Default",
            capabilities: ["disconnectHere"],
          },
          {
            environmentId: PRODUCTION_ID,
            name: "Production",
            capabilities: ["disconnectHere"],
          },
        ],
        excluded: [],
        available: true,
      },
    ],
    ...overrides,
  };
}

function expectedChange(kind: "exclude" | "fixed"): ConnectorScopeChange {
  const base = {
    ...OPERATION,
    owner: OWNER,
    expectedDirectoryRevision: "8",
    installationId: "installation-chat",
    installationGeneration: "2",
    scopeGeneration: "6",
  };
  return kind === "exclude"
    ? { ...base, kind: "exclude", target: DEFAULT }
    : { ...base, kind: "fixed", add: [], remove: [DEFAULT_ID] };
}

describe("scoped setting and connector intent", () => {
  it("accepts a preview only when operation identity, actor and target match", () => {
    expect(() => validateItemPreview(REQUEST, RESULT)).not.toThrow();
  });

  it.each([null, "another-receipt"])(
    "requires the exact inverse receipt when reviewing Undo, received %s",
    (inverseOf) => {
      const request = { ...REQUEST, inverseOf: "original-share" };
      expect(() =>
        validateItemPreview(request, {
          ...RESULT,
          preview: { ...RESULT.preview, inverseOf },
        }),
      ).toThrow();
    },
  );

  it.each([
    [
      "actor",
      {
        ...RESULT,
        preview: {
          ...RESULT.preview,
          operation: {
            ...REQUEST.operation,
            actor: { ...ACTOR, personId: "other-person" },
          },
        },
      },
    ],
    [
      "operation",
      {
        ...RESULT,
        preview: {
          ...RESULT.preview,
          operation: { ...REQUEST.operation, operationId: "other-operation" },
        },
      },
    ],
    [
      "fingerprint",
      {
        ...RESULT,
        preview: {
          ...RESULT.preview,
          operation: { ...REQUEST.operation, fingerprint: "old-fingerprint" },
        },
      },
    ],
    [
      "target revision",
      {
        ...RESULT,
        preview: {
          ...RESULT.preview,
          operation: {
            ...REQUEST.operation,
            target: { ...DEFAULT, accessRevision: "10" },
          },
        },
      },
    ],
    [
      "conflict",
      {
        ...RESULT,
        preview: {
          ...RESULT.preview,
          conflicts: [{ environmentId: PRODUCTION_ID, kind: "name" }],
        },
      },
    ],
  ] as const)("rejects a preview with mismatched %s", (_label, hostile) => {
    expect(() => validateItemPreview(REQUEST, hostile)).toThrow();
  });

  it("excludes the exact destination from an including-future installation", () => {
    expect(
      connectorChange(OPERATION, inventory({}), "installation-chat", DEFAULT),
    ).toEqual(expectedChange("exclude"));
  });

  it("removes the current destination from a fixed installation scope", () => {
    const fixed = inventory({
      installations: inventory({}).installations.map((installation) => ({
        ...installation,
        scope: "fixed",
      })),
    });

    expect(
      connectorChange(OPERATION, fixed, "installation-chat", DEFAULT),
    ).toEqual(expectedChange("fixed"));
  });

  it.each([
    [
      "owner",
      inventory({ owner: { kind: "team", teamId: "other-team" } }),
      DEFAULT,
    ],
    ["directory revision", inventory({ directoryRevision: "9" }), DEFAULT],
    ["environment", inventory({}), version(OTHER_ID, "8")],
    ["installation", inventory({ installations: [] }), DEFAULT],
    [
      "missing local disconnect authority",
      inventory({
        installations: inventory({}).installations.map((installation) => ({
          ...installation,
          usedIn: installation.usedIn.map((place) => ({
            ...place,
            capabilities: [],
          })),
        })),
      }),
      DEFAULT,
    ],
    [
      "unused current destination",
      inventory({
        installations: inventory({}).installations.map((installation) => ({
          ...installation,
          usedIn: [],
        })),
      }),
      DEFAULT,
    ],
  ] as const)(
    "refuses a connector change with mismatched %s",
    (_label, current, target) => {
      expect(() =>
        connectorChange(OPERATION, current, "installation-chat", target),
      ).toThrow();
    },
  );
});

it("refuses a local replacement preview that would replace every follower", () => {
  expect(() =>
    validateItemPreview(
      {
        ...REQUEST,
        action: "replace",
        scope: { kind: "here", environmentId: DEFAULT_ID },
      },
      RESULT,
    ),
  ).toThrow();
});

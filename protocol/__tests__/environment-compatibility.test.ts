import { describe, expect, it, vi } from "vitest";
import {
  dispatchScoped,
  readDirectoryPage,
  resolveLegacyTarget,
} from "../src/environment/compatibility";
import { directoryPageSchema } from "../src/environment/directory";
import {
  computerMoveSchema,
  discoverySchema,
  installTargetSchema,
  peerGrantSchema,
  spendSummarySchema,
  taskCreateSchema,
  taskMoveSchema,
  taskMoveStatusSchema,
  operationOutcomeSchema,
} from "../src/environment/operation-codecs";
import {
  connectorPreviewSchema,
  connectorReturnSchema,
  profileDeliverySchema,
  scopePreviewSchema,
  workStatusSchema,
} from "../src/environment/settings-codecs";
import type {
  DirectoryPage,
  EnvironmentActor,
} from "../src/environment/multi-environment";
import {
  outcomeBytes,
  scopedBytes,
} from "../src/environment/__tests__/environment-operations-fixtures";
import { directory } from "../src/environment/__tests__/multi-environment-fixtures";

const actor: EnvironmentActor = {
  personId: "person",
  seatId: "seat",
  actingAs: null,
};

const authorizedPage: DirectoryPage = directoryPageSchema.parse(directory);
const defaultEntry = authorizedPage.authorized[0];
const owner = defaultEntry.owner;
const page = (
  nextCursor: string,
  environmentId: string,
  directoryRevision: string,
): DirectoryPage =>
  directoryPageSchema.parse({
    ...directory,
    nextCursor,
    owners: directory.owners.map((row) => ({ ...row, directoryRevision })),
    authorized: [
      {
        ...defaultEntry,
        environmentId,
        directoryRevision,
        isDefault: environmentId === defaultEntry.environmentId,
      },
    ],
  });

describe("environment compatibility", () => {
  it("dispatches only the matching negotiated scoped method and does not retry or downgrade", () => {
    const send = vi.fn(() => "sent");
    const supported = new Map([["scoped.epic.create", { major: 1, minor: 0 }]]);
    expect(dispatchScoped("scoped.epic.create", supported, "op", send)).toBe(
      "sent",
    );
    expect(
      dispatchScoped("scoped.epic.create", new Map(), "op", send),
    ).toMatchObject({ kind: "upgradeRequired" });
    expect(
      dispatchScoped("scoped.epic.move", supported, "op", send),
    ).toMatchObject({
      kind: "upgradeRequired",
      capability: "scoped.epic.move",
    });
    expect(
      dispatchScoped(
        "scoped.epic.create",
        new Map([["scoped.epic.create", { major: 2, minor: 0 }]]),
        "op",
        send,
      ),
    ).toMatchObject({ kind: "upgradeRequired" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("resolves only compatible defaults and exact stable resource homes", () => {
    const allowed = directoryPageSchema.parse({
      ...directory,
      authorized: [{ ...defaultEntry, capabilities: ["createWork"] }],
    }).authorized[0];
    expect(
      resolveLegacyTarget({ kind: "owner", owner }, allowed, "createWork"),
    ).toBe(allowed);
    expect(
      resolveLegacyTarget(
        { kind: "owner", owner: { kind: "team", teamId: "sibling" } },
        defaultEntry,
        "read",
      ),
    ).toBeNull();
    expect(
      resolveLegacyTarget({ kind: "owner", owner }, defaultEntry, "createWork"),
    ).toBeNull();
    expect(
      resolveLegacyTarget(
        { kind: "owner", owner },
        { ...defaultEntry, isDefault: false },
        "read",
      ),
    ).toBeNull();
    const binding = {
      owner,
      environmentId: defaultEntry.environmentId,
      generation: defaultEntry.generation,
      boundEnvironmentId: defaultEntry.environmentId,
      hostId: "host",
      mode: "team" as const,
      kind: "personal" as const,
      sharingGeneration: 1,
      remoteAccessEpoch: 1,
      movingAcceptanceId: null,
    };
    const home = {
      taskId: "task",
      homeEnvironmentId: defaultEntry.environmentId,
      homeRevision: "1",
    };
    expect(
      resolveLegacyTarget(
        { kind: "resource", home, binding },
        defaultEntry,
        "read",
      ),
    ).toBe(defaultEntry);
    expect(
      resolveLegacyTarget(
        {
          kind: "resource",
          home: {
            ...home,
            homeEnvironmentId: "env_00000000000000000000000002",
          },
          binding,
        },
        defaultEntry,
        "read",
      ),
    ).toBeNull();
  });

  it("distinguishes a missing page from an empty one and restarts on scope or revision drift", () => {
    expect(readDirectoryPage(actor, undefined, null)).toBe("lookup");
    const empty = directoryPageSchema.parse({
      authorized: [],
      owners: [],
      nextCursor: null,
    });
    expect(readDirectoryPage(actor, empty, null)).toEqual({
      viewer: actor,
      page: empty,
    });

    const initialPage = page("cursor-1", "env_00000000000000000000000001", "4");
    const previous = { viewer: actor, page: initialPage };
    const next = page("cursor-2", "env_00000000000000000000000002", "4");
    expect(
      readDirectoryPage(
        actor,
        { ...initialPage, authorized: [defaultEntry, defaultEntry] },
        null,
      ),
    ).toBe("restart");
    expect(
      readDirectoryPage(
        actor,
        { ...next, authorized: [{ ...next.authorized[0], isDefault: true }] },
        previous,
      ),
    ).toBe("restart");
    expect(
      readDirectoryPage(
        actor,
        {
          ...next,
          owners: next.owners.map((row) => ({ ...row, capabilities: [] })),
        },
        previous,
      ),
    ).toBe("restart");
    expect(readDirectoryPage(actor, next, previous)).toEqual({
      viewer: actor,
      page: { ...next, authorized: [defaultEntry, ...next.authorized] },
    });
    expect(
      readDirectoryPage(
        actor,
        page("cursor-1", "env_00000000000000000000000002", "4"),
        previous,
      ),
    ).toBe("restart");
    expect(
      readDirectoryPage(
        { ...actor, actingAs: "env_00000000000000000000000002" },
        next,
        previous,
      ),
    ).toBe("restart");
    expect(
      readDirectoryPage(
        actor,
        page("cursor-2", "env_00000000000000000000000002", "5"),
        previous,
      ),
    ).toBe("restart");
    expect(
      readDirectoryPage(actor, next, { viewer: actor, page: authorizedPage }),
    ).toBe("restart");
  });

  it("round trips each scoped fixture through its matching operation or settings schema", () => {
    const cases = [
      ["discovery", discoverySchema],
      ["billing", spendSummarySchema],
      ["install", installTargetSchema],
      ["peer", peerGrantSchema],
      ["computerMove", computerMoveSchema],
      ["create", taskCreateSchema],
      ["move", taskMoveSchema],
      ["adoption", taskMoveStatusSchema],
      ["scope", scopePreviewSchema],
      ["profile", profileDeliverySchema],
      ["record", profileDeliverySchema],
      ["cancelled", connectorReturnSchema],
      ["connector", connectorPreviewSchema],
      ["admission", workStatusSchema],
    ] as const;
    for (const [key, schema] of cases) {
      const wire: unknown = JSON.parse(scopedBytes[key]);
      expect(schema.parse(wire)).toEqual(wire);
    }
    for (const bytes of outcomeBytes) {
      const wire: unknown = JSON.parse(bytes);
      expect(operationOutcomeSchema.parse(wire)).toEqual(wire);
    }
  });

  it("requires the explicit environment ID in an install target", () => {
    const install = installTargetSchema.parse(JSON.parse(scopedBytes.install));
    expect(
      installTargetSchema.safeParse({
        ...install,
        target: { ...install.target, environmentId: "default" },
      }).success,
    ).toBe(false);
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  dispatchScoped,
  readDirectoryPage,
  resolveLegacyTarget,
} from "../src/environment/compatibility";
import { directoryPageSchema } from "../src/environment/directory";
import {
  checklistSchema,
  historyEntrySchema,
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
  settingCommitRequestSchema,
  settingPreviewRequestSchema,
  workStatusSchema,
  workContextRequestSchema,
  workContextSchema,
  workStartSchema,
  workFinishSchema,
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
      ["start", workStartSchema],
      ["finish", workFinishSchema],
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

  it("takes only turn references from the host and keeps authority in the answer", () => {
    const {
      home,
      chatId,
      binding,
      operation: { actor, target },
    } = workStartSchema.parse(JSON.parse(scopedBytes.start));
    const request = { taskId: home.taskId, chatId, hostId: binding.hostId };
    const context = { home, actor, target, binding };
    expect(workContextRequestSchema.parse(request)).toEqual(request);
    expect(
      workContextRequestSchema.safeParse({ ...request, actor }).success,
    ).toBe(false);
    expect(workContextSchema.parse(context)).toEqual(context);
  });

  it("rejects a finish without the worker incarnation or a valid stop episode", () => {
    const finish = workFinishSchema.parse(JSON.parse(scopedBytes.finish));
    expect(
      workFinishSchema.safeParse({
        ...finish,
        start: { ...finish.start, workerIncarnation: undefined },
      }).success,
    ).toBe(false);
    expect(
      workFinishSchema.safeParse({ ...finish, stopEpisode: "-1" }).success,
    ).toBe(false);
  });

  it("preserves visible labels without changing the identifiers of checklist actions", () => {
    const { operation } = taskCreateSchema.parse(
      JSON.parse(scopedBytes.create),
    );
    const history = {
      eventId: "event",
      operationId: operation.operationId,
      actorRef: null,
      action: "scope.changed",
      atMs: 1,
      visibleChanges: [],
    };
    expect(historyEntrySchema.parse(history)).toEqual(history);
    const visible = {
      ...history,
      title: "Sharing changed",
      detail: "Added to Default",
    };
    expect(historyEntrySchema.parse(visible)).toEqual(visible);
    const blocker = {
      dependencyId: "task",
      kind: "task",
      count: 1,
      actions: ["move"],
    };
    const checklist = {
      target: operation.target,
      isDefault: false,
      revision: "1",
      state: "occupied",
      blockers: [blocker],
      survivingShares: [],
    };
    expect(checklistSchema.parse(checklist)).toEqual(checklist);
    const named = {
      ...checklist,
      blockers: [
        { ...blocker, label: "Review", type: "Task", destination: "Default" },
      ],
    };
    expect(checklistSchema.parse(named)).toEqual(named);
  });

  it("keeps a Move preview’s visible readers and chat labels separate from the existing identifiers", () => {
    const move = taskMoveSchema.parse(JSON.parse(scopedBytes.move));
    const preview = {
      ...move,
      previousAudienceSize: 2,
      gainedReaders: ["Meera"],
      lostReaders: [],
      bots: [{ chatId: "chat", name: "Review" }],
      channels: [{ chatId: "chat", label: "Design", provider: "Slack" }],
    };
    expect(taskMoveSchema.parse(preview)).toEqual(preview);
    expect(
      taskMoveSchema.safeParse({ ...preview, previousAudienceSize: -1 })
        .success,
    ).toBe(false);
  });

  it("accepts a replacement value only on commit and forbids it on retirement", () => {
    const { operation } = taskCreateSchema.parse(
      JSON.parse(scopedBytes.create),
    );
    const preview = {
      operation,
      scope: { kind: "includingFuture" },
      kind: "variable",
      key: "theme",
      os: "any",
      itemRevision: "1",
      action: "replace",
    };
    expect(settingPreviewRequestSchema.parse(preview)).toEqual(preview);
    expect(
      settingPreviewRequestSchema.safeParse({ ...preview, value: "dark" })
        .success,
    ).toBe(false);
    const commit = { ...preview, previewRef: "preview" };
    expect(settingCommitRequestSchema.safeParse(commit).success).toBe(false);
    expect(
      settingCommitRequestSchema.parse({ ...commit, value: "dark" }),
    ).toHaveProperty("value", "dark");
    const create = {
      ...preview,
      action: "create",
      itemRevision: "0",
      kind: "secret",
    };
    expect(settingPreviewRequestSchema.parse(create)).toEqual(create);
    expect(
      settingPreviewRequestSchema.safeParse({ ...create, value: "example" })
        .success,
    ).toBe(false);
    const firstWrite = { ...create, previewRef: "preview" };
    expect(settingCommitRequestSchema.safeParse(firstWrite).success).toBe(
      false,
    );
    expect(
      settingCommitRequestSchema.parse({ ...firstWrite, value: "example" }),
    ).toEqual({ ...firstWrite, value: "example" });
    const retire = { ...commit, kind: "profile", action: "retire" };
    expect(settingCommitRequestSchema.parse(retire)).toEqual(retire);
    expect(
      settingCommitRequestSchema.safeParse({ ...retire, value: "dark" })
        .success,
    ).toBe(false);
    const local = { ...commit, action: "onlyHere" };
    expect(settingCommitRequestSchema.parse(local)).toEqual(local);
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

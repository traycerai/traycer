/**
 * A command intent the app still holds is unconfirmed work.
 *
 * The registry that answers "does this window hold unsynced words" is the one
 * the quit gate, the window close and the update door all ask. A window whose
 * only unconfirmed work is a queued rename, delete, move, status change or
 * Epic title has no document divergence (`isDirty` is false), so a registry
 * that reads dirtiness alone says "nothing to lose" while the intent lives
 * only in this renderer.
 *
 * A terminal refusal the person has already been shown has no write left to
 * lose, so it must not make the app ask.
 */
import { afterEach, describe, expect, it } from "vitest";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-pending-intent";

type WriteAnswer = Promise<{ readonly hostId: string }>;

async function openCleanSession(answer: () => WriteAnswer): Promise<{
  readonly handle: OpenedStoreForTest;
  readonly artifactId: string;
  readonly otherParentId: string;
}> {
  const driver = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: driver.factories,
    writeCommand: answer,
  });
  await handle.flush();
  const artifactId = "ticket";
  const otherParentId = "spec";
  const record = { parentId: null, revision: 0 };
  driver.serve(
    laneTask({
      artifactRecords: [
        laneArtifactRecord({
          ...record,
          kind: "ticket",
          id: artifactId,
          title: "Ticket",
          status: 0,
        }),
        laneArtifactRecord({
          ...record,
          kind: "spec",
          id: otherParentId,
          title: "Spec",
        }),
      ],
    }),
  );
  await handle.flush();
  __getOpenEpicRegistryForTests().acquireMounted(EPIC_ID, () => handle);
  return { handle, artifactId, otherParentId };
}

function intentsFor(
  artifactId: string,
  otherParentId: string,
): ReadonlyArray<EpicWriteCommandIntent> {
  return [
    { kind: "rename-artifact", artifactId, title: "Renamed" },
    { kind: "delete-artifact", artifactId },
    { kind: "reparent-artifact", artifactId, parentId: otherParentId },
    {
      kind: "update-artifact-status",
      artifactId,
      artifactType: "ticket",
      status: 2,
    },
    { kind: "update-epic-title", title: "Renamed epic", updatedAt: 1 },
  ];
}

const INTENT_KINDS: ReadonlyArray<EpicWriteCommandIntent["kind"]> = [
  "rename-artifact",
  "delete-artifact",
  "reparent-artifact",
  "update-artifact-status",
  "update-epic-title",
];

async function enqueue(
  handle: OpenedStoreForTest,
  intent: EpicWriteCommandIntent,
): Promise<void> {
  const commandId = await handle.store.getState().enqueueWriteCommand(intent);
  // A refused enqueue must not masquerade as the case passing or failing.
  expect(commandId).not.toBeNull();
  await handle.flush();
}

describe("a command intent the app still holds", () => {
  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
  });

  it.each(INTENT_KINDS)(
    "a window whose only unconfirmed work is a pending %s is listed as unsynced",
    async (kind) => {
      const { handle, artifactId, otherParentId } = await openCleanSession(
        () => new Promise<{ readonly hostId: string }>(() => {}),
      );
      const intent = intentsFor(artifactId, otherParentId).find(
        (one) => one.kind === kind,
      );
      if (intent === undefined) throw new Error(`no intent for ${kind}`);
      await enqueue(handle, intent);

      expect(handle.store.getState().isDirty).toBe(false);
      expect(handle.store.getState().writeCommands).toHaveLength(1);
      const registry = __getOpenEpicRegistryForTests();
      expect(registry.getUnsyncedEdits().map((row) => row.epicId)).toEqual([
        EPIC_ID,
      ]);
      expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);
    },
  );

  // GUARD (passes today): a refusal the person has been shown is not owed
  // anything, so a window holding only that must not make the app ask.
  it("a window whose only record is a terminal refusal is not listed as unsynced", async () => {
    const { handle, artifactId } = await openCleanSession(() =>
      Promise.reject(new Error("the host refused this command")),
    );
    await enqueue(handle, {
      kind: "rename-artifact",
      artifactId,
      title: "Renamed",
    });
    await expect
      .poll(() =>
        handle.store
          .getState()
          .writeCommands.map((record) => record.resolution?.kind),
      )
      .toEqual(["rejected"]);

    const registry = __getOpenEpicRegistryForTests();
    expect(registry.getUnsyncedEdits()).toEqual([]);
    expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(false);
  });

  // GUARD (passes today): with no intent and no divergence the registry is
  // empty, so the new rows above are witnessed by the intent and nothing else.
  it("a clean window with no intent is not listed as unsynced", async () => {
    await openCleanSession(
      () => new Promise<{ readonly hostId: string }>(() => {}),
    );
    expect(__getOpenEpicRegistryForTests().getUnsyncedEdits()).toEqual([]);
  });
});

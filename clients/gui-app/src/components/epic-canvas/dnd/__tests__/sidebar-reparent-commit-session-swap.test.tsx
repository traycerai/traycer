/**
 * An artifact move still waiting for its answer when its session goes away.
 * The registry, the session's write queue and the drop's commit are real; only
 * the notice's toast surface is a spy.
 */
import { publishMountedSidebarTask } from "./mount-projected-sidebar-task";
import { sidebarDragBinding } from "@/components/epic-canvas/dnd/sidebar-index-drag";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commitSidebarReparentDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  openLoadedEpicSessionAtHost,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { EpicSessionEndedError } from "@/stores/epics/open-epic/store";
import { registerEditableEpicSession } from "@/stores/epics/open-epic/test-support/editable-epic-session-fixture";
import {
  laneArtifactRecord,
  NO_LANE_STATE_CHANGES,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-reparent-session-swap";

const { toastNotice } = vi.hoisted(() => ({
  toastNotice: vi.fn<(message: string, data: unknown) => void>(),
}));
vi.mock("sonner", async (importOriginal) => {
  const actual = await importOriginal<typeof import("sonner")>();
  return { ...actual, toast: Object.assign(toastNotice, actual.toast) };
});

/** The notice for a write whose answer never came back. */
const NO_REPLY_NOTICE =
  "No reply came back, so this may or may not have gone through.";

interface PendingMove {
  readonly session: OpenedStoreForTest;
  /** Settles once the session has ended the move's wait. */
  readonly waitEnded: () => Promise<void>;
}

/**
 * A mounted session, and an artifact dropped under another whose command is
 * queued and never answered, as when the computer cannot be reached.
 */
async function dropMoveWithoutAnswer(): Promise<PendingMove> {
  const { handle: session, lanes } = registerEditableEpicSession({
    epicId: EPIC_ID,
    title: "Synthetic task",
    userId: null,
    hostId: "test-host",
    writes: [],
    deferWriteCompletion: true,
  });
  const parent = "spec-parent";
  const child = "spec-child";
  lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [
      laneArtifactRecord({
        id: parent,
        kind: "spec",
        title: "Parent",
        parentId: null,
        revision: 1,
      }),
      laneArtifactRecord({
        id: child,
        kind: "spec",
        title: "Child",
        parentId: null,
        revision: 1,
      }),
    ],
  });
  await session.flush();
  publishMountedSidebarTask(EPIC_ID, "tab-reparent-session-swap");
  // The queue's answer to the submission, which the commit may react to.
  const submissions: Promise<string | null>[] = [];
  const state = session.store.getState;
  vi.spyOn(session.store, "getState").mockImplementation(() => ({
    ...state(),
    submitWriteCommand: (intent) => {
      const submission = state().submitWriteCommand(intent);
      if (submission !== "busy") submissions.push(submission);
      return submission;
    },
  }));

  commitSidebarReparentDrop({
    epicId: EPIC_ID,
    sourceNodeId: child,
    newParentId: parent,
    panelId: "artifacts",
    viewTabId: "tab-reparent-session-swap",
    binding: sidebarDragBinding({
      epicId: EPIC_ID,
      viewTabId: "tab-reparent-session-swap",
      nodeId: child,
    }),
  });

  // Whatever the commit attached to a submission has run once it has settled.
  await Promise.all(submissions);
  const [queued] = session.store.getState().writeCommands;
  expect(queued.intent).toEqual({
    kind: "reparent-artifact",
    artifactId: child,
    parentId: parent,
  });
  return {
    session,
    waitEnded: async () => {
      await expect(
        session.store.getState().waitForWriteCommand(queued.commandId),
      ).rejects.toBeInstanceOf(EpicSessionEndedError);
    },
  };
}

describe("an artifact move still pending when its session goes away", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    toastNotice.mockClear();
  });

  afterEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    vi.restoreAllMocks();
  });

  it("tells the person it may or may not have gone through when the task moved to another computer", async () => {
    const { session, waitEnded } = await dropMoveWithoutAnswer();
    const successor = openLoadedEpicSessionAtHost(EPIC_ID, "other-host");

    replaceMountedEpicSession(session, successor);
    await waitEnded();

    expect(toastNotice.mock.calls.map(([message]) => message)).toEqual([
      NO_REPLY_NOTICE,
    ]);
  });

  it("says nothing when the tab is closed and no session is mounted for the task", async () => {
    const { waitEnded } = await dropMoveWithoutAnswer();

    __getOpenEpicRegistryForTests().release(EPIC_ID, "discard", null);
    await waitEnded();

    expect({
      mounted: __getOpenEpicRegistryForTests().peek(EPIC_ID),
      notices: toastNotice.mock.calls,
    }).toEqual({ mounted: null, notices: [] });
  });
});

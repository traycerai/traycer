/**
 * Integrated cover for the artifact-search availability gate.
 *
 * The sibling `epic-sidebar-artifact-search.test.tsx` mocks `use-epic-store`
 * file-wide, so it can prove what the shell DOES with the gate's answer but not
 * that a real artifact deletion produces that answer: it swaps a plain value and
 * forces a rerender. That leaves the notification half - records-lane commit,
 * projector, `artifacts.allIds`, Zustand subscription, re-render - entirely
 * unexercised, and that chain is app code, not library behaviour.
 *
 * So this file mocks nothing. It drives a real `createOpenEpicStore` through the
 * same `EpicSessionContext` the app uses, serves artifact rows on its records
 * lane the way the host would, and asserts the hook flips WITHOUT any manual
 * rerender.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneStateSnapshot,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LanePermissionRole,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useArtifactSearchAvailable } from "@/components/epic-canvas/sidebar/artifact-search-availability";

const EPIC_ID = "epic-availability";

interface OpenedSession {
  readonly handle: OpenedStoreForTest;
  readonly lanes: LaneSessionDriver;
}

let opened: OpenedStoreForTest | null = null;

afterEach(() => {
  cleanup();
  opened?.dispose();
  opened = null;
});

/** An editor's served task by default; `null` is a role the host never stated. */
async function openStore(
  permissionRole: LanePermissionRole,
  artifactIds: readonly string[],
): Promise<OpenedSession> {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic",
        permissionRole,
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: lanes.factories,
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  opened = handle;
  lanes.serve(
    laneTask({
      title: "Epic",
      permissionRole,
      artifactRecords: artifactIds.map((id) => specRecord(id, 1)),
    }),
  );
  await act(async () => {
    await handle.flush();
  });
  return { handle, lanes };
}

/**
 * An editor's task whose lanes are open but not yet answered; the caller
 * delivers what the host sends.
 */
function openUnansweredStore(): OpenedSession {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: lanes.factories,
    writeCommand: null,
  });
  opened = handle;
  return { handle, lanes };
}

function specRecord(artifactId: string, revision: number) {
  return laneArtifactRecord({
    id: artifactId,
    kind: "spec",
    title: "Spec One",
    parentId: null,
    revision,
  });
}

async function addArtifact(
  session: OpenedSession,
  artifactId: string,
): Promise<void> {
  await act(async () => {
    session.lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [specRecord(artifactId, 1)],
    });
    await session.handle.flush();
  });
}

async function deleteArtifact(
  session: OpenedSession,
  artifactId: string,
): Promise<void> {
  await act(async () => {
    session.lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactTombstones: [
        {
          kind: "spec",
          id: artifactId,
          title: "Spec One",
          deletedAt: "2026-11-28T00:00:00.000Z",
          revision: 2,
        },
      ],
    });
    await session.handle.flush();
  });
}

/** Renders the gate's answer, so a re-render is observable as text. */
function AvailabilityProbe() {
  const available = useArtifactSearchAvailable();
  return <span role="status">{available ? "yes" : "no"}</span>;
}

function availability(): string {
  return screen.getByRole("status").textContent;
}

function renderProbe(session: OpenedSession): void {
  render(
    <EpicSessionContext.Provider value={session.handle}>
      <AvailabilityProbe />
    </EpicSessionContext.Provider>,
  );
}

describe("useArtifactSearchAvailable against a real Epic store", () => {
  it("answers no for an Epic with no artifacts", async () => {
    renderProbe(await openStore("editor", []));
    expect(availability()).toBe("no");
  });

  it("flips to yes when a first artifact lands, with no forced rerender", async () => {
    const session = await openStore("editor", []);
    renderProbe(session);
    expect(availability()).toBe("no");

    await addArtifact(session, "art-1");

    // No rerender was requested: the records-lane commit alone has to reach the
    // hook through the projector and the store subscription.
    expect(availability()).toBe("yes");
  });

  it("flips back to no when the last artifact is deleted", async () => {
    const session = await openStore("editor", ["art-1"]);
    renderProbe(session);
    expect(availability()).toBe("yes");

    // The transition the shell's close-on-empty effect depends on. The sibling
    // suite can only simulate this one.
    await deleteArtifact(session, "art-1");

    expect(availability()).toBe("no");
  });

  it("stays yes while any artifact remains", async () => {
    const session = await openStore("editor", ["art-1", "art-2"]);
    renderProbe(session);

    await deleteArtifact(session, "art-1");

    // Emptiness is the gate, not a count: one survivor still offers search.
    expect(availability()).toBe("yes");
  });

  it("keeps search available during reconnect and hides it when the host refuses access", async () => {
    const session = await openStore("editor", ["art-1"]);
    renderProbe(session);
    expect(availability()).toBe("yes");

    await act(async () => {
      session.lanes
        .statusCallbacks()
        .onConnectionStatus("open", null, null, null);
      await session.handle.flush();
    });
    expect(session.handle.store.getState().permissionRole).toBeNull();
    expect(availability()).toBe("yes");

    await act(async () => {
      session.lanes.statusCallbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code: "EPIC_ACCESS_DENIED",
            reason: "Access to the task was revoked",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
          signInVerdict: null,
        },
        null,
        null,
      );
      await session.handle.flush();
    });
    const state = session.handle.store.getState();
    expect(state.artifacts.allIds).toEqual(["art-1"]);
    expect(state.accessLost).toBe(true);
    expect(availability()).toBe("no");
  });

  it("answers no while the role is not yet known", async () => {
    // The records answer has landed, with an artifact; the status answer, with
    // the role, has not.
    const session = openUnansweredStore();
    await act(async () => {
      session.lanes
        .statusCallbacks()
        .onConnectionStatus("open", null, null, null);
      session.lanes
        .stateCallbacks()
        .onConnectionStatus("open", null, null, null);
      session.lanes.stateCallbacks().onSnapshot(
        laneStateSnapshot({
          authorityEpoch: "epoch-1",
          basis: "cold",
          position: 0,
          title: "Epic",
          artifactRecords: [specRecord("art-1", 1)],
          deletedArtifacts: [],
          commentThreads: [],
        }),
      );
      await session.handle.flush();
    });
    const state = session.handle.store.getState();
    expect(state.artifacts.allIds).toEqual(["art-1"]);
    expect(state.permissionRole).toBeNull();

    renderProbe(session);
    expect(availability()).toBe("no");
  });
});

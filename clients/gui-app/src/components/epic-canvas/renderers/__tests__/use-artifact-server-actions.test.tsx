import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  COMPUTER_HOST_ID,
  openProofScenario,
} from "@/lib/registries/test-support/successor-body-rig";
import { useArtifactServerActions } from "../use-artifact-server-actions";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { useWaitRigHooks } from "@/lib/registries/test-support/epic-session-wait-rig";
import { openAllOnPool } from "@/lib/registries/test-support/epic-session-wait-rig-more";
import { assertPoolTaskLanes } from "@/lib/registries/test-support/epic-session-pool-test-support";
import { closeDenied } from "@/lib/registries/test-support/pool-task-tab-fixture";

const NAME = "server-actions-transport-loss";

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
});

describe("action admission on an authoritative deletion", () => {
  useWaitRigHooks();

  it("closes the real gate when a deletion arrives on the state lane", async () => {
    const name = "gate-deletion";
    const rig = await openAllOnPool(name, 1);
    const artifactId = rig.documents[0].artifactId;
    const hook = renderHook(() =>
      useArtifactServerActions({
        handle: rig.poolHandle,
        epicId: rig.epicId,
        viewTabId: rig.tabId,
        artifactId,
        artifactKind: "spec",
        held: false,
        editable: true,
        canDraftComment: true,
        hasRole: true,
        hasPositiveLoss: false,
      }),
    );
    expect(hook.result.current.canWriteNow()).toBe(true);
    assertPoolTaskLanes(rig.poolSession, "Expected pool lanes");
    const deleted = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: `${name}-pool`,
      seq: 1,
      artifactUpserts: [],
      artifactTombstones: [
        {
          kind: "spec",
          id: artifactId,
          title: "Synthetic document",
          deletedAt: "2026-12-04T00:00:00.000Z",
          revision: 2,
        },
      ],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
      roleClaims: null,
    });
    if (deleted.kind !== "delta")
      throw new Error("Expected deletion transition");
    const stateLane = rig.poolSession.state;
    act(() => stateLane.onDelta(deleted));
    await rig.flush();
    expect(hook.result.current.canWriteNow()).toBe(false);
    expect(hook.result.current.canCommentNow()).toBe(false);
  });

  it("closes the real gate on a transport access denial", async () => {
    const rig = await openAllOnPool("gate-access-denied", 1);
    const artifactId = rig.documents[0].artifactId;
    const hook = renderHook(() =>
      useArtifactServerActions({
        handle: rig.poolHandle,
        epicId: rig.epicId,
        viewTabId: rig.tabId,
        artifactId,
        artifactKind: "spec",
        held: false,
        editable: true,
        canDraftComment: true,
        hasRole: true,
        hasPositiveLoss: false,
      }),
    );
    expect(hook.result.current.canWriteNow()).toBe(true);
    closeDenied(rig.poolSession, "state");
    await rig.flush();
    await waitFor(() => expect(hook.result.current.canWriteNow()).toBe(false));
    expect(hook.result.current.canCommentNow()).toBe(false);
  });
});

describe("useArtifactServerActions", () => {
  async function openReadyScenario(name: string) {
    const epicId = `epic-${name}`;
    const artifactId = `spec-${name}`;
    const tabId = `tab-${name}`;
    const scenario = await openProofScenario({
      name,
      hosts: [{ hostId: COMPUTER_HOST_ID, minor: 5 }],
      seed: ["Synthetic title", "Synthetic body"],
      seedPosition: 1,
      openedByApp: new Map(),
    });
    await scenario.settle();
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (handle === null) throw new Error("expected the open proof session");
    const hook = renderHook(
      () =>
        useArtifactServerActions({
          handle,
          epicId,
          viewTabId: tabId,
          artifactId,
          artifactKind: "spec",
          held: false,
          editable: true,
          canDraftComment: true,
          hasRole: true,
          hasPositiveLoss: false,
        }),
      {
        wrapper: ({ children }) => (
          <EpicSessionPresentationContext.Provider value={null}>
            {children}
          </EpicSessionPresentationContext.Provider>
        ),
      },
    );
    return { scenario, handle, epicId, artifactId, hook };
  }

  it("rechecks the real store after the serving transport drops", async () => {
    const { scenario, hook } = await openReadyScenario(NAME);

    expect(hook.result.current.canWriteNow()).toBe(true);
    act(() => scenario.lose(scenario.first));
    await act(async () => scenario.settle());
    await waitFor(() => expect(hook.result.current.canWriteNow()).toBe(false));
  });

  it("denies captured actions synchronously when the published body binding changes", async () => {
    const { handle, artifactId, hook } = await openReadyScenario(
      "server-actions-display-proof-gap",
    );
    const displayed = handle.getDisplayedBodyTarget?.(artifactId) ?? null;
    if (displayed === null) throw new Error("Expected displayed body target");
    expect(hook.result.current.canWriteNow()).toBe(true);
    expect(hook.result.current.canCommentNow()).toBe(true);
    const canWriteNow = hook.result.current.canWriteNow;
    const canCommentNow = hook.result.current.canCommentNow;
    const callbackReads: {
      readonly renderedWrite: boolean;
      readonly dispatch: boolean[];
    }[] = [];
    const unsubscribe = handle.store.subscribe((state) => {
      if (
        state.artifactRooms.attachmentByArtifactId?.[artifactId] !==
        "synthetic-next-attachment"
      )
        return;
      callbackReads.push({
        renderedWrite: hook.result.current.canWrite,
        dispatch: [canWriteNow(), canCommentNow()],
      });
    });

    act(() => {
      handle.store.setState((state) => ({
        artifactRooms: {
          ...state.artifactRooms,
          attachmentByArtifactId: {
            ...state.artifactRooms.attachmentByArtifactId,
            [artifactId]: "synthetic-next-attachment",
          },
        },
      }));
    });

    expect(callbackReads).toEqual([
      { renderedWrite: true, dispatch: [false, false] },
    ]);
    expect(hook.result.current.canWriteNow()).toBe(false);
    expect(hook.result.current.canCommentNow()).toBe(false);
    expect(handle.getDisplayedBodyTarget?.(artifactId)).toBe(displayed);

    act(() => {
      handle.store.setState((state) => ({
        artifactRooms: {
          ...state.artifactRooms,
          attachmentByArtifactId: {
            ...state.artifactRooms.attachmentByArtifactId,
            [artifactId]: displayed.attachment,
          },
          docGuidByArtifactId: {
            ...state.artifactRooms.docGuidByArtifactId,
            [artifactId]: displayed.docGuid,
          },
        },
      }));
    });
    expect(canWriteNow()).toBe(true);
    expect(canCommentNow()).toBe(true);
    unsubscribe();
  });

  it("rejects a tombstone synchronously while the live row is still present", async () => {
    const { handle, artifactId, hook } = await openReadyScenario(
      "server-actions-tombstone-window",
    );
    expect(hook.result.current.canWriteNow()).toBe(true);

    act(() => {
      handle.store.setState((state) => ({
        deletedArtifacts: {
          byId: {
            ...state.deletedArtifacts.byId,
            [artifactId]: {
              id: artifactId,
              kind: "spec",
              title: "Synthetic title",
              deletedAt: "2026-12-04T00:00:00.000Z",
              status: null,
            },
          },
          allIds: [...state.deletedArtifacts.allIds, artifactId],
        },
      }));
    });

    expect(handle.store.getState().artifacts.byId[artifactId]).toBeDefined();
    expect(hook.result.current.canWriteNow()).toBe(false);
  });
});

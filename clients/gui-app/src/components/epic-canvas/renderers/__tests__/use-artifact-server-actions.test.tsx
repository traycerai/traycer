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

  it("withdraws actions when the mounted display no longer matches projected body proof", async () => {
    const { handle, artifactId, hook } = await openReadyScenario(
      "server-actions-display-proof-gap",
    );
    const displayed = handle.getDisplayedBodyTarget?.(artifactId) ?? null;
    expect(displayed).not.toBeNull();
    expect(hook.result.current.canWriteNow()).toBe(true);
    expect(hook.result.current.canCommentNow()).toBe(true);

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

    expect(hook.result.current.canWriteNow()).toBe(false);
    expect(hook.result.current.canCommentNow()).toBe(false);
    expect(handle.getDisplayedBodyTarget?.(artifactId)).toBe(displayed);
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

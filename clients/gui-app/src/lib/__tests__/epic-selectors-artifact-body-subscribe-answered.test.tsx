import { act, renderHook } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import type { ReactNode } from "react";
import * as Y from "yjs";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useEpicArtifactBodySubscribeAnswered } from "@/lib/epic-selectors";
import type { ArtifactStreamCallbacks } from "@traycer-clients/shared/host-transport/artifact-stream-client";
import { artifactSubscribeServerFrameSchemaV10 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

it.each(["editor", "viewer"] as const)(
  "reports the first body answer for a %s and clears it when access is revoked",
  async (permissionRole) => {
    const lanes = createLaneSessionDriver({
      unaries: absentLaneUnaries(),
      onLanesOpened: null,
    });
    const artifactId = "art-1";
    const task = laneTask({
      permissionRole,
      artifactRecords: [
        laneArtifactRecord({
          id: artifactId,
          kind: "spec",
          title: "Spec One",
          parentId: null,
          revision: 0,
        }),
      ],
    });
    const body: { callbacks: ArtifactStreamCallbacks | null } = {
      callbacks: null,
    };
    const handle = openStoreForTest({
      epicId: "epic-subscribe-answered",
      userId: null,
      factories: {
        laneSelection: {
          ...lanes.factories.laneSelection,
          artifactStreamClientFactory: ({ callbacks }) => {
            body.callbacks = callbacks;
            return {
              close: () => undefined,
              applyUpdate: () => undefined,
              awareness: () => undefined,
            };
          },
        },
      },
      writeCommand: null,
    });
    onTestFinished(() => handle.dispose());
    lanes.serve(task);
    const { result } = renderHook(
      () => useEpicArtifactBodySubscribeAnswered(artifactId, undefined),
      {
        wrapper: ({ children }: { readonly children: ReactNode }) => (
          <EpicSessionContext value={handle}>{children}</EpicSessionContext>
        ),
      },
    );
    const release = handle.store
      .getState()
      .acquireArtifactBodyLease(artifactId);
    onTestFinished(release);
    await act(() => handle.flush());
    expect(result.current).toBe(false);

    const callbacks = body.callbacks;
    if (callbacks === null) throw new Error("expected the body subscription");
    const doc = new Y.Doc();
    onTestFinished(() => doc.destroy());
    const seed = artifactSubscribeServerFrameSchemaV10.parse({
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: task.authorityEpoch,
      artifactId,
      docGuid: "doc-guid",
      stateVectorBase64: encodeDocStateVectorBase64(doc),
    });
    if (seed.kind !== "doc") throw new Error("expected a body seed");
    await act(async () => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onDoc(seed, Y.encodeStateAsUpdate(doc));
      await handle.flush();
    });
    expect(result.current).toBe(true);

    await act(async () => {
      lanes.statusCallbacks().onTransition(
        {
          kind: "permissionChanged",
          hasBinaryPayload: false,
          authorityEpoch: task.authorityEpoch,
          securityEpoch: 2,
          permissionRole: null,
        },
        true,
      );
      await handle.flush();
    });
    expect(result.current).toBe(false);
  },
);

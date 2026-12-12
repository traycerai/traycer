import { act, waitFor } from "@testing-library/react";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  isMainToWorkerFrame,
  isWorkerToMainFrame,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import { expect, it, onTestFinished } from "vitest";
import * as Y from "yjs";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  edits,
  openReleaseRig,
  paragraphBodyDoc,
  paragraphTexts,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";

function records(epoch: string, artifactId: string) {
  return {
    ...poolStateLaneSnapshot(epoch, "Synthetic task"),
    artifactRecords: [
      {
        kind: "spec" as const,
        id: artifactId,
        folderName: artifactId + "-folder",
        title: "Synthetic artifact",
        createdAt: 1000,
        updatedAt: 1000,
        createdManually: true,
        parentId: null,
        revision: 1,
      },
    ],
  };
}

function fatal(code: "POOL_TASK_UNAVAILABLE" | "FORBIDDEN") {
  return {
    kind: "fatalError" as const,
    signInVerdict: null,
    details: {
      code,
      reason: "Synthetic terminal lane",
      incompatibleMethods: null,
      upgradeGuidance: null,
      retryable: false,
    },
  };
}

function seed(
  doc: Y.Doc,
  artifactId: string,
  binding: { authorityEpoch: string; docGuid: string; publishedSeq: number },
) {
  const frame = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    artifactId,
    ...binding,
    stateVectorBase64: encodeDocStateVectorBase64(doc),
  });
  if (frame.kind !== "doc") throw new Error("expected body seed");
  return frame;
}

function projection({ data }: BridgeMessageEventLike): object | null {
  if (
    !isWorkerToMainFrame(data) ||
    data.frame !== "event" ||
    data.event.kind !== "projection"
  )
    return null;
  const value = data.event.value;
  return typeof value === "object" ? value : null;
}

it.each(["ready", "denied before records", "denied during chat read"] as const)(
  "settles one fresh computer candidate (%s) after the fenced return and pool failure",
  async (result) => {
    onTestFinished(prepareHeldBodyReleaseWorld());
    const name = "synthetic-fenced-return";
    const epoch = name + "-first-return";
    const epicId = "epic-" + name;
    const rig = await openReleaseRig({
      name,
      paragraphs: ["Synthetic baseline"],
      minors: { pool: 5, computer: 5 },
      staysOnComputer: false,
    });
    await rig.type(edits.append(0, "synthetic confirmed"));
    await rig.poolAnswers(72, undefined);
    const registry = __getOpenEpicRegistryForTests();
    const outgoing = registry.peek(epicId);
    assertTestFixture(outgoing, "expected mounted pool");
    if (result === "denied during chat read") {
      act(() => {
        beginPendingChatCreation(epicId, {
          chatId: "synthetic-chat",
          hostId: outgoing.hostId,
          parentChatId: null,
          title: "",
          ownerUserId: "synthetic-user",
        });
      });
      await waitFor(() =>
        expect(outgoing.store.getState().holdsPendingChatCreations).toBe(true),
      );
    }

    await rig.beginComputerReturn();
    const {
      artifactId,
      transportSpy: { sessions, workers },
    } = rig;
    const pool = sessions[1];
    const candidate = sessions[2];
    const poolWorker = workers[1];
    const candidateWorker = workers[2];
    assertPoolTaskLanes(pool, "expected outgoing pool lanes");
    assertPoolTaskLanes(candidate, "expected pending computer lanes");
    assertTestFixture(poolWorker, "expected outgoing pool worker");
    assertTestFixture(candidateWorker, "expected pending computer worker");
    act(() => {
      candidate.status.onConnectionStatus("open", null, null, null);
      candidate.state.onConnectionStatus("open", null, null, null);
      candidate.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
      candidate.state.onSnapshot(records(epoch, artifactId));
    });
    await waitFor(() =>
      assertTestFixture(
        candidate.bodyLanes[0],
        "expected pending computer body lane",
      ),
    );
    const lane = candidate.bodyLanes[0];
    const priorDoc = paragraphBodyDoc(artifactId, ["Synthetic baseline"], 551);
    onTestFinished(() => priorDoc.destroy());
    act(() => {
      lane.callbacks.onConnectionStatus("open", null, null, null);
      lane.callbacks.onDoc(
        seed(priorDoc, artifactId, {
          authorityEpoch: epoch,
          docGuid: name + "-candidate-body",
          publishedSeq: 70,
        }),
        Y.encodeStateAsUpdate(priorDoc),
      );
    });
    await act(async () => candidateWorker.flush());
    expect(registry.peek(epicId)).toBe(outgoing);

    let installedFence = false;
    onTestFinished(
      registry.subscribe(() => {
        const current = registry.peek(epicId);
        if (
          current !== outgoing &&
          current?.store.getState().poolTaskStatus === "replace"
        ) {
          installedFence = true;
        }
      }),
    );

    let seenFence = false;
    let seenClose = false;
    const observeFence = (event: BridgeMessageEventLike): void => {
      const value = projection(event);
      if (value === null) return;
      if (Reflect.get(value, "poolTaskStatus") === "replace") seenFence = true;
      if (Reflect.get(value, "hostTransportStatus") === "closed")
        seenClose = true;
    };
    const tap = candidateWorker.createWorker();
    tap.addEventListener("message", observeFence);
    onTestFinished(() => tap.removeEventListener("message", observeFence));
    candidateWorker.setDelivery("queued");
    act(() =>
      candidate.status.onSnapshot(
        poolStatusLaneSnapshot(epoch + "-replaced"),
        true,
      ),
    );
    await act(async () => {
      while (!seenFence && (await candidateWorker.deliverNext())) {
        if (seenClose) throw new Error("expected replace before close");
      }
    });
    expect(seenFence).toBe(true);
    expect(seenClose).toBe(false);
    expect(registry.peek(epicId)).toBe(outgoing);

    act(() =>
      pool.status.onConnectionStatus(
        "closed",
        fatal("POOL_TASK_UNAVAILABLE"),
        null,
        null,
      ),
    );
    await act(async () => poolWorker.flush());
    expect(outgoing.store.getState().poolTaskStatus).toBe("failed");
    expect(installedFence).toBe(false);
    await waitFor(() => expect(sessions).toHaveLength(4));
    const fresh = sessions[3];
    const freshWorker = workers[3];
    assertPoolTaskLanes(fresh, "expected one fresh computer candidate");
    assertTestFixture(freshWorker, "expected fresh computer worker");
    expect(registry.peek(epicId)).toBe(outgoing);
    const retained = outgoing.store.getState().getArtifactFragment(artifactId);
    assertTestFixture(retained?.doc, "expected outgoing body still mounted");
    expect(retained.doc.isDestroyed).toBe(false);

    const freshEpoch = epoch + "-fresh";
    act(() => {
      fresh.status.onConnectionStatus("open", null, null, null);
      fresh.state.onConnectionStatus("open", null, null, null);
      if (result !== "denied before records") {
        fresh.status.onSnapshot(poolStatusLaneSnapshot(freshEpoch), true);
      }
    });
    await act(async () => freshWorker.flush());
    expect(registry.peek(epicId)).toBe(outgoing);

    if (result === "ready") {
      act(() => fresh.state.onSnapshot(records(freshEpoch, artifactId)));
      await waitFor(() => {
        expect(registry.peek(epicId)).not.toBe(outgoing);
        expect(registry.heldArtifactBody(epicId, artifactId)?.source).toBe(
          outgoing,
        );
        assertTestFixture(
          fresh.bodyLanes[0],
          "expected fresh computer body lane",
        );
      });
      const freshDoc = new Y.Doc();
      onTestFinished(() => freshDoc.destroy());
      Y.applyUpdate(freshDoc, rig.poolSavedUpdate());
      act(() => {
        fresh.bodyLanes[0].callbacks.onConnectionStatus(
          "open",
          null,
          null,
          null,
        );
        fresh.bodyLanes[0].callbacks.onDoc(
          seed(freshDoc, artifactId, {
            authorityEpoch: freshEpoch,
            docGuid: name + "-fresh-body",
            publishedSeq: 72,
          }),
          Y.encodeStateAsUpdate(freshDoc),
        );
      });
      await waitFor(() =>
        expect(registry.heldArtifactBody(epicId, artifactId)).toBeNull(),
      );
      const displayed = registry
        .peek(epicId)
        ?.store.getState()
        .getArtifactFragment(artifactId);
      assertTestFixture(displayed, "expected installed fresh body");
      expect(displayed).not.toBe(retained);
      expect(paragraphTexts(displayed)).toEqual([
        "Synthetic baseline synthetic confirmed",
      ]);
    } else {
      let chatReadSent = false;
      let releaseRead: (() => void) | null = null;
      if (result === "denied during chat read") {
        releaseRead = poolWorker.holdMainFramesFrom((data) => {
          if (
            !isMainToWorkerFrame(data) ||
            data.frame !== "call" ||
            data.call.kind !== "chat-creations/read"
          )
            return false;
          chatReadSent = true;
          return true;
        });
        act(() => fresh.state.onSnapshot(records(freshEpoch, artifactId)));
        await waitFor(() => expect(chatReadSent).toBe(true));
        expect(registry.peek(epicId)).toBe(outgoing);
      }

      let provedLoss = false;
      const observeLoss = (event: BridgeMessageEventLike): void => {
        const value = projection(event);
        if (value !== null && Reflect.get(value, "accessLost") === true)
          provedLoss = true;
      };
      const freshTap = freshWorker.createWorker();
      freshTap.addEventListener("message", observeLoss);
      onTestFinished(() =>
        freshTap.removeEventListener("message", observeLoss),
      );
      act(() =>
        fresh.status.onConnectionStatus(
          "closed",
          fatal("FORBIDDEN"),
          null,
          null,
        ),
      );
      await act(async () => freshWorker.flush());
      expect(provedLoss).toBe(true);
      const denied = registry.peek(epicId);
      assertTestFixture(denied, "expected fresh denial installed");
      expect(denied.store.getState().accessLost).toBe(true);
      expect(denied).not.toBe(outgoing);

      if (releaseRead !== null) {
        await act(async () => {
          releaseRead();
          await poolWorker.flush();
        });
        expect(registry.peek(epicId)).toBe(denied);
        expect(denied.store.getState().accessLost).toBe(true);
      }
    }

    await act(async () => {
      await candidateWorker.flush();
      await freshWorker.flush();
    });
    expect(sessions).toHaveLength(4);
    expect(installedFence).toBe(false);
  },
);

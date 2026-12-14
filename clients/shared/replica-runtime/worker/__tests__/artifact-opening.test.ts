import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import type { OpenViewConfirmation } from "@traycer/protocol/host/open-view";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  IStreamClient,
  StreamParamsProvider,
} from "../../../host-transport/i-stream-client";
import type { IStreamSession } from "../../../host-transport/i-stream-session";
import { OpenViewClient } from "../../../host-transport/open-view-client";
import type { ParamsOf } from "../../../host-transport/ws-stream-client";
import {
  activateOpeningArtifact,
  bindOpeningArtifact,
  subscribeOpeningArtifact,
} from "../artifact-opening";

interface SessionRecord {
  readonly method: string;
  readonly sent: StreamFrameEnvelope[];
  readonly sentBytes: (Uint8Array | null)[];
  readonly close: Mock<() => void>;
  readonly session: IStreamSession;
  emit(frame: StreamFrameEnvelope, bytes: Uint8Array | null): void;
  emitStatus(state: "open" | "connecting" | "reconnecting" | "closed"): void;
}

interface RecordingClient {
  readonly client: IStreamClient<HostStreamRpcRegistry>;
  readonly records: SessionRecord[];
  sessions(method: string): SessionRecord[];
}

function recordingClient(supportsVersion: boolean): RecordingClient {
  const records: SessionRecord[] = [];
  const sessionsByMethod = new Map<string, SessionRecord[]>();
  function open(method: string): IStreamSession {
    let receive:
      | ((envelope: StreamFrameEnvelope, bytes: Uint8Array | null) => void)
      | undefined;
    let status:
      | ((
          state: "open" | "connecting" | "reconnecting" | "closed",
          reason: null,
          retry: null,
          continuity: null,
        ) => void)
      | undefined;
    const sent: StreamFrameEnvelope[] = [];
    const sentBytes: (Uint8Array | null)[] = [];
    const close = vi.fn<() => void>();
    const record: SessionRecord = {
      method,
      sent,
      sentBytes,
      close,
      session: {
        sendClientFrame(envelope, bytes) {
          sent.push(envelope);
          sentBytes.push(bytes?.slice() ?? null);
        },
        onServerFrame(handler) {
          receive = handler;
        },
        onStatusChange(handler) {
          status = handler;
        },
        requestReconnect() {},
        hasSentOpenRequest: () => true,
        getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
        close,
      },
      emit(frame, bytes) {
        receive?.(frame, bytes);
      },
      emitStatus(state) {
        status?.(state, null, null, null);
      },
    };
    records.push(record);
    const methodRecords = sessionsByMethod.get(method) ?? [];
    methodRecords.push(record);
    sessionsByMethod.set(method, methodRecords);
    return record.session;
  }
  const baseClient = {
    subscribe<Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
      _params: ParamsOf<HostStreamRpcRegistry, Method>,
    ) {
      return open(method);
    },
    subscribeAtVersion<Method extends keyof HostStreamRpcRegistry & string>(
      method: Method,
      _version: SchemaVersion,
      _params: ParamsOf<HostStreamRpcRegistry, Method>,
    ) {
      return open(method);
    },
    subscribeWithParamsProvider<
      Method extends keyof HostStreamRpcRegistry & string,
    >(
      method: Method,
      _paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
    ) {
      return open(method);
    },
    getMethodSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  const client: IStreamClient<HostStreamRpcRegistry> = supportsVersion
    ? baseClient
    : {
        subscribe: baseClient.subscribe,
        subscribeWithParamsProvider: baseClient.subscribeWithParamsProvider,
        getMethodSchemaVersion: baseClient.getMethodSchemaVersion,
      };
  return {
    client,
    records,
    sessions(method: string) {
      return sessionsByMethod.get(method) ?? [];
    },
  };
}

function pane(
  rig: RecordingClient,
  attemptId: string,
  authorize: boolean,
  paneId: string,
  generation: number,
): {
  value: Parameters<typeof bindOpeningArtifact>[1];
  controller: AbortController;
  fail: Mock<() => void>;
  seed: Mock<Parameters<typeof bindOpeningArtifact>[1]["seed"]>;
} {
  const control = new AbortController();
  const opening = new OpenViewClient({
    client: rig.client,
    request: {
      epicId: "epic-1",
      environmentId: null,
      hostId: "host-1",
      home: { kind: "local", hostId: "host-1", generation: 4 },
      windowId: "window-1",
      paneId,
      generation,
      resource: { kind: "artifact", artifactId: "artifact-1", target: null },
      preview: null,
    },
    onEvent: () => undefined,
    onClose: () => undefined,
  });
  if (authorize) {
    const stream = rig.sessions("epic.openView").at(-1);
    if (!stream) throw new Error("expected the open-view control session");
    const binding = { attemptId, viewId: `view-${attemptId}` };
    stream.emit(
      {
        kind: "reserved",
        hasBinaryPayload: false,
        binding,
        subscriberId: `subscriber-${attemptId}`,
        readId: null,
        preview: null,
      },
      null,
    );
    stream.emit(
      {
        kind: "granted",
        hasBinaryPayload: false,
        binding,
        sequence: 0,
        remainingMs: 10_000,
        canDraft: false,
        home: { kind: "local", hostId: "host-1", generation: 4 },
        environmentId: null,
      },
      null,
    );
  }
  const fail = vi.fn<() => void>();
  const seed = vi.fn<Parameters<typeof bindOpeningArtifact>[1]["seed"]>();
  return {
    value: {
      epicId: "epic-1",
      artifactId: "artifact-1",
      opening,
      signal: control.signal,
      generation: () => undefined,
      seed,
      confirm: vi.fn(),
      fail,
    },
    controller: control,
    fail,
    seed,
  };
}

describe("artifact opening worker lane", () => {
  it("retains one body lane across an aborted pane and ignores stale frames", () => {
    const rig = recordingClient(true);
    const first = pane(rig, "attempt-1", true, "pane-1", 1);
    bindOpeningArtifact(rig.client, first.value);
    const lane = subscribeOpeningArtifact(rig.client, () => ({
      epicId: "epic-1",
      artifactId: "artifact-1",
      authorityEpoch: "epoch-1",
    }));
    if (!lane) throw new Error("expected the registered artifact subscription");
    const events: StreamFrameEnvelope[] = [];
    lane.onServerFrame((frame) => events.push(frame));
    const firstBody = rig.sessions("artifact.subscribe")[0];
    expect(firstBody).toBeDefined();
    expect(rig.sessions("artifact.subscribe")).toHaveLength(1);
    const seed = {
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: "epoch-1",
      artifactId: "artifact-1",
      docGuid: "doc-guid-1",
      stateVectorBase64: "",
      openingCut: {
        revision: "rev-1",
        anchor: "block:1",
        window: 0,
        empty: false,
      },
    } satisfies StreamFrameEnvelope;
    firstBody?.emit(seed, new Uint8Array([1]));
    expect(first.seed).toHaveBeenCalledWith(
      "doc-guid-1",
      seed.openingCut,
      undefined,
    );
    expect(events).toEqual([seed]);

    first.controller.abort();
    expect(firstBody?.close).toHaveBeenCalledTimes(1);
    const second = pane(rig, "attempt-2", true, "pane-2", 2);
    bindOpeningArtifact(rig.client, second.value);
    const bodySessions = rig.sessions("artifact.subscribe");
    expect(bodySessions).toHaveLength(2);
    firstBody?.emit(seed, new Uint8Array([1]));
    bodySessions[1]?.emit(seed, new Uint8Array([1]));
    expect(second.seed).toHaveBeenCalledTimes(1);
    expect(events).toEqual([seed, seed]);

    expect(second.fail).not.toHaveBeenCalled();
    expect(rig.sessions("artifact.subscribe")).toHaveLength(2);
    lane.close();
    first.value.opening.close();
    second.value.opening.close();
  });

  it.each(["non-writer", "writer"] as const)(
    "keeps two confirmed panes on one body lane when the %s aborts",
    (abortedPane) => {
      const rig = recordingClient(true);
      const first = pane(rig, "attempt-writer", true, "pane-writer", 1);
      const second = pane(rig, "attempt-survivor", true, "pane-survivor", 1);
      bindOpeningArtifact(rig.client, first.value);
      const lane = subscribeOpeningArtifact(rig.client, () => ({
        epicId: "epic-1",
        artifactId: "artifact-1",
        authorityEpoch: "epoch-1",
      }));
      if (!lane)
        throw new Error("expected the registered artifact subscription");
      const events: StreamFrameEnvelope[] = [];
      lane.onServerFrame((frame) => events.push(frame));

      bindOpeningArtifact(rig.client, second.value);
      const bodies = rig.sessions("artifact.subscribe");
      expect(first.fail).not.toHaveBeenCalled();
      expect(second.fail).not.toHaveBeenCalled();
      expect(bodies).toHaveLength(2);

      const cut = {
        revision: "same-revision",
        anchor: "block:1",
        window: 0,
        empty: false,
      } as const;
      const seed = {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "shared-doc-guid",
        stateVectorBase64: "",
        openingCut: cut,
      } satisfies StreamFrameEnvelope;
      const confirmations = [first, second].map((entry, index) => {
        const binding = entry.value.opening.binding;
        if (!binding) throw new Error("expected each pane's bound attempt");
        const confirmation: OpenViewConfirmation = {
          kind: "openViewConfirmed",
          hasBinaryPayload: false,
          binding,
          subscriberId: `subscriber-${binding.attemptId}`,
          cut,
          confirmationId: `confirmation-${index}`,
          readId: null,
        };
        return { entry, binding, confirmation };
      });
      for (const [index, body] of bodies.entries()) {
        const confirmed = confirmations[index];
        if (!confirmed)
          throw new Error("expected the matching pane confirmation");
        body.emitStatus("open");
        body.emit(seed, new Uint8Array([1]));
        body.emit(confirmed.confirmation, null);
        expect(confirmed.entry.seed).toHaveBeenCalledWith(
          "shared-doc-guid",
          cut,
          undefined,
        );
        expect(confirmed.entry.value.confirm).toHaveBeenCalledWith(
          confirmed.confirmation,
        );
        confirmed.entry.value.opening.confirmApplied(
          confirmed.confirmation,
          (accepted) => confirmed.entry.value.opening.painted(accepted),
        );
        rig.sessions("epic.openView")[index]?.emit(
          {
            kind: "ready",
            hasBinaryPayload: false,
            binding: confirmed.binding,
            confirmationId: confirmed.confirmation.confirmationId,
            canWrite: true,
          },
          null,
        );
        activateOpeningArtifact(
          rig.client,
          "epic-1",
          "artifact-1",
          confirmed.entry.controller.signal,
        );
      }
      expect(events.filter((frame) => frame.kind === "doc")).toEqual([seed]);
      expect(first.seed).toHaveBeenCalledTimes(1);
      expect(second.seed).toHaveBeenCalledTimes(1);

      lane.sendClientFrame(
        {
          kind: "applyUpdate",
          artifactId: "artifact-1",
          docGuid: "shared-doc-guid",
          hasBinaryPayload: true,
        },
        new Uint8Array([2]),
      );
      expect(bodies[0]?.sent).toHaveLength(1);
      expect(bodies[1]?.sent).toHaveLength(0);
      bodies[0]?.emit(
        {
          kind: "docAck",
          hasBinaryPayload: false,
          authorityEpoch: "epoch-1",
          artifactId: "artifact-1",
          docGuid: "shared-doc-guid",
          coverageStateVectorBase64: "",
        },
        null,
      );

      const writerAborted = abortedPane === "writer";
      const departed = writerAborted ? first : second;
      const departedBody = writerAborted ? bodies[0] : bodies[1];
      const survivorBody = writerAborted ? bodies[1] : bodies[0];
      departed.controller.abort();
      lane.sendClientFrame(
        {
          kind: "applyUpdate",
          artifactId: "artifact-1",
          docGuid: "shared-doc-guid",
          hasBinaryPayload: true,
        },
        new Uint8Array([3]),
      );
      expect(survivorBody?.sent).toHaveLength(writerAborted ? 1 : 2);
      expect(departedBody?.sent).toHaveLength(writerAborted ? 1 : 0);

      lane.close();
      first.value.opening.close();
      second.value.opening.close();
    },
  );

  it("rejects a late pane's unrelated projection, then confirms the shared projection and promotes it on owner release", () => {
    const rig = recordingClient(true);
    const first = pane(rig, "attempt-live-owner", true, "pane-owner", 1);
    bindOpeningArtifact(rig.client, first.value);
    const lane = subscribeOpeningArtifact(rig.client, () => ({
      epicId: "epic-1",
      artifactId: "artifact-1",
      authorityEpoch: "epoch-1",
    }));
    if (!lane) throw new Error("expected the registered artifact subscription");
    const events: StreamFrameEnvelope[] = [];
    lane.onServerFrame((frame) => events.push(frame));

    const firstBinding = first.value.opening.binding;
    const firstControl = rig.sessions("epic.openView").at(0);
    const firstBody = rig.sessions("artifact.subscribe").at(0);
    if (!firstBinding || !firstControl || !firstBody)
      throw new Error("expected the first pane's bound sessions");
    const firstCut = {
      revision: "live-revision",
      anchor: "block:first-anchor",
      window: 0,
      empty: false,
    } as const;
    const firstConfirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding: firstBinding,
      subscriberId: `subscriber-${firstBinding.attemptId}`,
      cut: firstCut,
      confirmationId: "confirmation-live-owner",
      readId: null,
    };
    const liveSeed = {
      kind: "doc",
      hasBinaryPayload: true,
      authorityEpoch: "epoch-1",
      artifactId: "artifact-1",
      docGuid: "actual-window-projection",
      stateVectorBase64: "projection-vector",
      openingCut: firstCut,
    } satisfies StreamFrameEnvelope;
    firstBody.emitStatus("open");
    firstBody.emit(liveSeed, new Uint8Array([1]));
    firstBody.emit(firstConfirmation, null);
    expect(first.seed).toHaveBeenCalledWith(
      "actual-window-projection",
      firstCut,
      undefined,
    );
    expect(first.value.confirm).toHaveBeenCalledWith(firstConfirmation);
    first.value.opening.confirmApplied(firstConfirmation, (accepted) =>
      first.value.opening.painted(accepted),
    );
    firstControl.emit(
      {
        kind: "ready",
        hasBinaryPayload: false,
        binding: firstBinding,
        confirmationId: firstConfirmation.confirmationId,
        canWrite: true,
      },
      null,
    );
    activateOpeningArtifact(
      rig.client,
      "epic-1",
      "artifact-1",
      first.controller.signal,
    );
    expect(first.value.opening.isReady()).toBe(true);

    const unrelated = pane(
      rig,
      "attempt-unrelated-projection",
      true,
      "pane-split",
      2,
    );
    expect(unrelated.value.opening.permits()).toBe(true);
    bindOpeningArtifact(rig.client, unrelated.value);
    const unrelatedBody = rig.sessions("artifact.subscribe").at(1);
    if (!unrelatedBody)
      throw new Error("expected the separately admitted split stream");
    const unrelatedCut = {
      revision: "unrelated-revision",
      anchor: "block:unrelated-anchor",
      window: 0,
      empty: false,
    } as const;
    unrelatedBody.emitStatus("open");
    unrelatedBody.emit(
      {
        ...liveSeed,
        docGuid: "distinct-registration-projection",
        stateVectorBase64: "unrelated-vector",
        openingCut: unrelatedCut,
      },
      new Uint8Array([9]),
    );
    expect(unrelated.fail).toHaveBeenCalledTimes(1);
    expect(unrelated.seed).not.toHaveBeenCalled();
    expect(unrelated.value.confirm).not.toHaveBeenCalled();
    expect(events.filter((frame) => frame.kind === "doc")).toEqual([liveSeed]);
    unrelated.controller.abort();
    expect(unrelatedBody.close).toHaveBeenCalledTimes(1);

    const retry = pane(rig, "attempt-split-retry", true, "pane-split", 3);
    bindOpeningArtifact(rig.client, retry.value);
    const retryBinding = retry.value.opening.binding;
    const retryControl = rig.sessions("epic.openView").at(2);
    const retryBody = rig.sessions("artifact.subscribe").at(2);
    if (!retryBinding || !retryControl || !retryBody)
      throw new Error("expected the retry's fresh bound sessions");
    const retryCut = {
      revision: "live-revision",
      anchor: "block:split-anchor",
      window: 0,
      empty: false,
    } as const;
    const retryConfirmation: OpenViewConfirmation = {
      kind: "openViewConfirmed",
      hasBinaryPayload: false,
      binding: retryBinding,
      subscriberId: `subscriber-${retryBinding.attemptId}`,
      cut: retryCut,
      confirmationId: "confirmation-split-retry",
      readId: null,
    };
    retryBody.emitStatus("open");
    retryBody.emit({ ...liveSeed, openingCut: retryCut }, new Uint8Array([1]));
    retryBody.emit(retryConfirmation, null);
    expect(retry.seed).toHaveBeenCalledWith(
      "actual-window-projection",
      retryCut,
      undefined,
    );
    expect(retry.value.confirm).toHaveBeenCalledWith(retryConfirmation);
    expect(events.filter((frame) => frame.kind === "doc")).toEqual([liveSeed]);
    retry.value.opening.confirmApplied(retryConfirmation, (accepted) =>
      retry.value.opening.painted(accepted),
    );
    retryControl.emit(
      {
        kind: "ready",
        hasBinaryPayload: false,
        binding: retryBinding,
        confirmationId: retryConfirmation.confirmationId,
        canWrite: true,
      },
      null,
    );
    activateOpeningArtifact(
      rig.client,
      "epic-1",
      "artifact-1",
      retry.controller.signal,
    );

    const firstUpdate = new Uint8Array([2]);
    lane.sendClientFrame(
      {
        kind: "applyUpdate",
        artifactId: "artifact-1",
        docGuid: "actual-window-projection",
        hasBinaryPayload: true,
      },
      firstUpdate,
    );
    expect(firstBody.sent).toHaveLength(1);
    expect(retryBody.sent).toHaveLength(0);

    first.controller.abort();
    expect(firstBody.sent).toHaveLength(1);
    expect(retryBody.sent).toHaveLength(1);
    expect(retryBody.sent[0]).toMatchObject({
      kind: "applyUpdate",
      artifactId: "artifact-1",
      docGuid: "actual-window-projection",
      hasBinaryPayload: true,
    });
    expect(retryBody.sentBytes[0]).toEqual(firstUpdate);
    retryBody.emit(
      {
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "actual-window-projection",
        coverageStateVectorBase64: "projection-vector",
      },
      null,
    );
    const subsequentUpdate = new Uint8Array([3]);
    lane.sendClientFrame(
      {
        kind: "applyUpdate",
        artifactId: "artifact-1",
        docGuid: "actual-window-projection",
        hasBinaryPayload: true,
      },
      subsequentUpdate,
    );
    expect(firstBody.sent).toHaveLength(1);
    expect(retryBody.sent).toHaveLength(2);
    expect(retryBody.sentBytes[1]).toEqual(subsequentUpdate);
    retryBody.emit(
      {
        kind: "docAck",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "actual-window-projection",
        coverageStateVectorBase64: "projection-vector",
      },
      null,
    );

    retry.controller.abort();
    lane.close();
    first.value.opening.close();
    unrelated.value.opening.close();
    retry.value.opening.close();
  });

  it.each(["activation", "dispatch", "revocation"] as const)(
    "delivers a retrying room failure before successor %s and authorizes only its pending update",
    (timing) => {
      const rig = recordingClient(true);
      const owner = pane(rig, "attempt-retry-owner", true, "pane-owner", 1);
      const successor = pane(
        rig,
        "attempt-retry-successor",
        true,
        "pane-successor",
        2,
      );
      bindOpeningArtifact(rig.client, owner.value);
      const lane = subscribeOpeningArtifact(rig.client, () => ({
        epicId: "epic-1",
        artifactId: "artifact-1",
        authorityEpoch: "epoch-1",
      }));
      if (!lane)
        throw new Error("expected the registered artifact subscription");
      const events: StreamFrameEnvelope[] = [];
      lane.onServerFrame((frame) => events.push(frame));
      bindOpeningArtifact(rig.client, successor.value);

      const bodies = rig.sessions("artifact.subscribe");
      const controls = rig.sessions("epic.openView");
      const ownerBody = bodies[0];
      const successorBody = bodies[1];
      const ownerControl = controls[0];
      const successorControl = controls[1];
      const ownerBinding = owner.value.opening.binding;
      const successorBinding = successor.value.opening.binding;
      if (
        !ownerBody ||
        !successorBody ||
        !ownerControl ||
        !successorControl ||
        !ownerBinding ||
        !successorBinding
      )
        throw new Error("expected two admitted body and control sessions");

      const firstCut = {
        revision: "retry-revision-1",
        anchor: "block:1",
        window: 0,
        empty: false,
      } as const;
      const firstSeed = {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "shared-retry-guid",
        stateVectorBase64: "vector-1",
        openingCut: firstCut,
      } satisfies StreamFrameEnvelope;
      const confirmations = [
        {
          entry: owner,
          binding: ownerBinding,
          confirmation: {
            kind: "openViewConfirmed",
            hasBinaryPayload: false,
            binding: ownerBinding,
            subscriberId: `subscriber-${ownerBinding.attemptId}`,
            cut: firstCut,
            confirmationId: "confirmation-retry-owner",
            readId: null,
          } satisfies OpenViewConfirmation,
        },
        {
          entry: successor,
          binding: successorBinding,
          confirmation: {
            kind: "openViewConfirmed",
            hasBinaryPayload: false,
            binding: successorBinding,
            subscriberId: `subscriber-${successorBinding.attemptId}`,
            cut: firstCut,
            confirmationId: "confirmation-retry-successor",
            readId: null,
          } satisfies OpenViewConfirmation,
        },
      ];
      for (const [index, body] of bodies.entries()) {
        const admitted = confirmations[index];
        if (!admitted) throw new Error("expected pane-specific confirmation");
        body.emitStatus("open");
        body.emit(firstSeed, new Uint8Array([1]));
        body.emit(admitted.confirmation, null);
        admitted.entry.value.opening.confirmApplied(
          admitted.confirmation,
          (accepted) => admitted.entry.value.opening.painted(accepted),
        );
        controls[index]?.emit(
          {
            kind: "ready",
            hasBinaryPayload: false,
            binding: admitted.binding,
            confirmationId: admitted.confirmation.confirmationId,
            canWrite: true,
          },
          null,
        );
      }
      expect(owner.value.opening.isReady()).toBe(true);
      expect(successor.value.opening.isReady()).toBe(true);
      activateOpeningArtifact(
        rig.client,
        "epic-1",
        "artifact-1",
        owner.controller.signal,
      );

      const pendingBytes = new Uint8Array([2, 4, 6]);
      lane.sendClientFrame(
        {
          kind: "applyUpdate",
          artifactId: "artifact-1",
          docGuid: "shared-retry-guid",
          hasBinaryPayload: true,
        },
        pendingBytes,
      );
      expect(ownerBody.sent).toHaveLength(1);
      expect(ownerBody.sentBytes[0]).toEqual(pendingBytes);
      expect(successorBody.sent).toHaveLength(0);

      owner.controller.abort();
      const activate = () =>
        activateOpeningArtifact(
          rig.client,
          "epic-1",
          "artifact-1",
          successor.controller.signal,
        );
      if (timing !== "activation") activate();
      const before = timing === "activation" ? 0 : 1;
      expect(successorBody.sent).toHaveLength(before);
      const retryingFrame = {
        kind: "unavailable",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        code: "bodyUnavailable",
        reason: "artifact-room-retrying",
        terminal: false,
      } satisfies StreamFrameEnvelope;
      successorBody.emit(retryingFrame, null);
      expect(events).toContainEqual(retryingFrame);
      expect(successor.fail).not.toHaveBeenCalled();
      expect(successorBody.sent).toHaveLength(before);

      const blockedBytes = new Uint8Array([8]);
      lane.sendClientFrame(
        {
          kind: "applyUpdate",
          artifactId: "artifact-1",
          docGuid: "shared-retry-guid",
          hasBinaryPayload: true,
        },
        blockedBytes,
      );
      expect(successorBody.sent).toHaveLength(before);

      if (timing === "activation") activate();
      expect(successorBody.sent).toHaveLength(1);
      expect(successorBody.sent[0]).toMatchObject({
        kind: "applyUpdate",
        artifactId: "artifact-1",
        docGuid: "shared-retry-guid",
        hasBinaryPayload: true,
      });
      expect(successorBody.sentBytes[0]).toEqual(pendingBytes);
      const queuedRetry = successorBody.sent[0];
      if (!queuedRetry) throw new Error("expected a queued successor retry");
      expect(hostDispatchIsCurrent(queuedRetry)).toBe(true);
      if (timing === "revocation") {
        successor.value.opening.close();
        expect(hostDispatchIsCurrent(queuedRetry)).toBe(false);
        successor.controller.abort();
        lane.close();
        owner.value.opening.close();
        return;
      }

      const currentCut = {
        revision: "retry-revision-2",
        anchor: "block:2",
        window: 0,
        empty: false,
      } as const;
      successorBody.emit(
        {
          ...firstSeed,
          stateVectorBase64: "vector-2",
          openingCut: currentCut,
        },
        new Uint8Array([3]),
      );
      expect(successor.seed).toHaveBeenLastCalledWith(
        "shared-retry-guid",
        currentCut,
        undefined,
      );
      expect(successorBody.sent).toHaveLength(1);

      successorBody.emit(
        {
          kind: "docAck",
          hasBinaryPayload: false,
          authorityEpoch: "epoch-1",
          artifactId: "artifact-1",
          docGuid: "shared-retry-guid",
          coverageStateVectorBase64: "vector-2",
        },
        null,
      );
      expect(events.slice(-2).map((frame) => frame.kind)).toEqual([
        "doc",
        "docAck",
      ]);
      expect(hostDispatchIsCurrent(queuedRetry)).toBe(false);
      successor.value.opening.close();
      lane.sendClientFrame(
        {
          kind: "applyUpdate",
          artifactId: "artifact-1",
          docGuid: "shared-retry-guid",
          hasBinaryPayload: true,
        },
        new Uint8Array([9]),
      );
      expect(successorBody.sent).toHaveLength(1);

      successor.controller.abort();
      lane.close();
      owner.value.opening.close();
      successor.value.opening.close();
    },
  );

  it("does not open without permission and drops writes after permission is lost", () => {
    const rig = recordingClient(true);
    const denied = pane(rig, "attempt-denied", false, "pane-denied", 1);
    bindOpeningArtifact(rig.client, denied.value);
    expect(denied.fail).toHaveBeenCalledTimes(1);
    expect(rig.sessions("artifact.subscribe")).toHaveLength(0);
    denied.value.opening.close();

    const admitted = pane(rig, "attempt-admitted", true, "pane-admitted", 1);
    bindOpeningArtifact(rig.client, admitted.value);
    const lane = subscribeOpeningArtifact(rig.client, () => ({
      epicId: "epic-1",
      artifactId: "artifact-1",
      authorityEpoch: "epoch-1",
    }));
    if (!lane) throw new Error("expected the registered artifact subscription");
    const body = rig.sessions("artifact.subscribe")[0];
    expect(body).toBeDefined();
    admitted.value.opening.close();
    lane.sendClientFrame(
      { kind: "needPublishedSeq", hasBinaryPayload: false },
      null,
    );
    lane.sendClientFrame(
      { kind: "update", hasBinaryPayload: true },
      new Uint8Array([1]),
    );
    expect(body?.sent).toHaveLength(0);
    lane.close();
    admitted.value.opening.close();
  });

  it.each([true, false])(
    "restores the ordinary lane after a bound seed with canWrite=%s",
    async (canWrite) => {
      const rig = recordingClient(true);
      const lane = subscribeOpeningArtifact(rig.client, () => ({
        epicId: "epic-1",
        artifactId: "artifact-1",
        authorityEpoch: "epoch-1",
      }));
      if (!lane)
        throw new Error("expected the versioned ordinary subscription");
      const events: StreamFrameEnvelope[] = [];
      const statuses: string[] = [];
      lane.onServerFrame((frame) => events.push(frame));
      lane.onStatusChange((state) => statuses.push(state));
      const ordinary = rig.sessions("artifact.subscribe")[0];
      expect(ordinary).toBeDefined();

      const ordinarySeed = {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "ordinary-guid",
        stateVectorBase64: "",
      } satisfies StreamFrameEnvelope;
      ordinary?.emit(ordinarySeed, new Uint8Array([1]));
      expect(events).toEqual([ordinarySeed]);

      const selected = pane(rig, "attempt-selected", true, "pane-selected", 1);
      bindOpeningArtifact(rig.client, selected.value);
      expect(ordinary?.close).toHaveBeenCalledTimes(1);
      expect(rig.sessions("artifact.subscribe")).toHaveLength(2);
      expect(statuses).toContain("reconnecting");
      ordinary?.emit(ordinarySeed, new Uint8Array([1]));
      expect(events).toEqual([ordinarySeed]);

      const binding = selected.value.opening.binding;
      if (!binding) throw new Error("expected the selected opening binding");
      const confirmation: OpenViewConfirmation = {
        kind: "openViewConfirmed",
        hasBinaryPayload: false,
        binding,
        subscriberId: `subscriber-attempt-selected`,
        cut: { revision: "rev-1", anchor: "block:1", window: 0, empty: false },
        confirmationId: "confirmation-selected",
        readId: null,
      };
      const bound = rig.sessions("artifact.subscribe")[1];
      const seed = {
        kind: "doc",
        hasBinaryPayload: true,
        authorityEpoch: "epoch-1",
        artifactId: "artifact-1",
        docGuid: "bound-guid",
        stateVectorBase64: "",
        openingCut: confirmation.cut,
      } satisfies StreamFrameEnvelope;
      bound?.emit(seed, new Uint8Array([2]));
      bound?.emitStatus("open");
      expect(statuses.at(-1)).toBe("connecting");
      expect(selected.seed).toHaveBeenCalledTimes(1);
      expect(events).toEqual([ordinarySeed, seed]);
      selected.value.opening.confirmApplied(confirmation, (accepted) => {
        selected.value.opening.painted(accepted);
      });
      activateOpeningArtifact(
        rig.client,
        "epic-1",
        "artifact-1",
        selected.controller.signal,
      );
      expect(statuses.at(-1)).toBe("connecting");
      rig.sessions("epic.openView").at(-1)?.emit(
        {
          kind: "ready",
          hasBinaryPayload: false,
          binding,
          confirmationId: confirmation.confirmationId,
          canWrite,
        },
        null,
      );
      expect(selected.value.opening.canAct()).toBe(canWrite);
      activateOpeningArtifact(
        rig.client,
        "epic-1",
        "artifact-1",
        selected.controller.signal,
      );
      expect(statuses.at(-1)).toBe("open");
      activateOpeningArtifact(
        rig.client,
        "epic-1",
        "artifact-1",
        selected.controller.signal,
      );
      expect(statuses.filter((state) => state === "open")).toHaveLength(1);

      selected.controller.abort();
      expect(statuses.at(-1)).toBe("reconnecting");
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      const resumed = rig.sessions("artifact.subscribe").at(-1);
      expect(rig.sessions("artifact.subscribe")).toHaveLength(3);
      resumed?.emit(ordinarySeed, new Uint8Array([3]));
      expect(events.at(-1)).toEqual(ordinarySeed);
      lane.close();
      selected.value.opening.close();
    },
  );

  it("returns null when the client cannot pin a subscription version", () => {
    const rig = recordingClient(false);
    expect(
      subscribeOpeningArtifact(rig.client, () => ({
        epicId: "epic-1",
        artifactId: "artifact-1",
        authorityEpoch: "epoch-1",
      })),
    ).toBeNull();
  });
});

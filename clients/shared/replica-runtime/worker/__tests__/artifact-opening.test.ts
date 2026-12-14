import { describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import type { OpenViewConfirmation } from "@traycer/protocol/host/open-view";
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
    const close = vi.fn<() => void>();
    const record: SessionRecord = {
      method,
      sent,
      close,
      session: {
        sendClientFrame(envelope) {
          sent.push(envelope);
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

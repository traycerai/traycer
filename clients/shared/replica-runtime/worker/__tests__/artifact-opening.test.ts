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
): {
  value: Parameters<typeof bindOpeningArtifact>[1];
  controller: AbortController;
  fail: Mock<() => void>;
  seed: Mock<
    (
      guid: string,
      cut: Parameters<Parameters<typeof bindOpeningArtifact>[1]["seed"]>[1],
    ) => void
  >;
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
      paneId: "pane-1",
      generation: 2,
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
  const seed =
    vi.fn<
      (
        guid: string,
        cut: Parameters<Parameters<typeof bindOpeningArtifact>[1]["seed"]>[1],
      ) => void
    >();
  return {
    value: {
      epicId: "epic-1",
      artifactId: "artifact-1",
      opening,
      signal: control.signal,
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
  it("retains one ordinary body lane, rejects duplicate leases, and ignores a replaced session", () => {
    const rig = recordingClient(true);
    const first = pane(rig, "attempt-1", true);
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
    expect(first.seed).toHaveBeenCalledWith("doc-guid-1", seed.openingCut);
    expect(events).toEqual([seed]);

    first.controller.abort();
    expect(firstBody?.close).toHaveBeenCalledTimes(1);
    const second = pane(rig, "attempt-2", true);
    bindOpeningArtifact(rig.client, second.value);
    const bodySessions = rig.sessions("artifact.subscribe");
    expect(bodySessions).toHaveLength(2);
    firstBody?.emit(seed, new Uint8Array([1]));
    bodySessions[1]?.emit(seed, new Uint8Array([1]));
    expect(second.seed).toHaveBeenCalledTimes(1);
    expect(events).toEqual([seed, seed]);

    const duplicate = pane(rig, "attempt-3", true);
    bindOpeningArtifact(rig.client, duplicate.value);
    expect(duplicate.fail).toHaveBeenCalledTimes(1);
    expect(rig.sessions("artifact.subscribe")).toHaveLength(2);
    lane.close();
    first.value.opening.close();
    second.value.opening.close();
    duplicate.value.opening.close();
  });

  it("does not open without permission and drops writes after permission is lost", () => {
    const rig = recordingClient(true);
    const denied = pane(rig, "attempt-denied", false);
    bindOpeningArtifact(rig.client, denied.value);
    expect(denied.fail).toHaveBeenCalledTimes(1);
    expect(rig.sessions("artifact.subscribe")).toHaveLength(0);
    denied.value.opening.close();

    const admitted = pane(rig, "attempt-admitted", true);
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

      const selected = pane(rig, "attempt-selected", true);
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

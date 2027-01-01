/**
 * A host stream client that serves the export plan
 * (`epic.index.exportSelection`) and ordinary body reads
 * (`artifact.subscribe`), for suites that run the real reader or Artifacts
 * actions against it.
 *
 *   const client = createFakeIndexExportStreamClient();
 *   handleStreamClients.set(handle, client.stream);
 *   client.servePlan([entry("a-1", null), entry("a-2", null), end(2, 0)]);
 *   client.serveBodies((read) => read.emitDoc(`# ${read.artifactId}`));
 *
 * - Frames are checked against the method's schema when the test hands them
 *   over, so a fixture that breaks the contract fails loudly.
 * - A plan is driven by the credit window the contract defines: the fake
 *   sends a frame only while it holds credit, and `end` and `unavailable`
 *   spend none. A grant past the window fails the test.
 * - `plans` and `bodies` are every stream opened so far, so a test reads what
 *   was asked (`request`) and how it ended (`closed`).
 */
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamConnectionStatus,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
  type ArtifactSubscribeOpenRequestV10,
  type ArtifactSubscribeOpenRequestV19,
} from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  epicIndexExportSelectionServerFrameSchemaV11,
  type EpicIndexExportSelectionOpenRequestV10,
  type EpicIndexExportSelectionServerFrameV11,
} from "@traycer/protocol/host/epic/index-export";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { prepareStreamSubscribeRequest } from "@traycer/protocol/host-transport/remote/stream-codec";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import { artifactDocumentBundle } from "@/editor-core";
import {
  handleHostIds,
  handleStreamClients,
} from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export const EXPORT_METHOD = "epic.index.exportSelection";
export const BODY_METHOD = "artifact.subscribe";
const PLAN_VERSION = {
  major: 1,
  minor: hostStreamRpcRegistry[EXPORT_METHOD][1].latestMinor,
};
const BODY_VERSION = {
  major: 1,
  minor: ARTIFACT_SUBSCRIBE_IDENTITY_GUARD_MINOR,
};

export type PlanFrame = EpicIndexExportSelectionServerFrameV11;
type SkippedFrame = Extract<PlanFrame, { kind: "skipped" }>;

export const PLAN_EPOCH = "epoch-1";

/** An `entry` frame for a Markdown artifact. */
export function entryFrame(args: {
  readonly id: string;
  readonly parentId: string | null;
  readonly title: string;
  readonly authorityEpoch: string;
  readonly hasSavedText?: boolean;
}): PlanFrame {
  return epicIndexExportSelectionServerFrameSchemaV11.parse({
    kind: "entry",
    authorityEpoch: args.authorityEpoch,
    hasBinaryPayload: false,
    artifactId: args.id,
    artifactKind: "spec",
    title: args.title,
    parentId: args.parentId,
    ...(args.hasSavedText === undefined
      ? {}
      : { hasSavedText: args.hasSavedText }),
  });
}

export function skippedFrame(args: {
  readonly id: string;
  readonly reason: SkippedFrame["reason"];
  readonly title: string | null;
  readonly authorityEpoch: string;
}): PlanFrame {
  return epicIndexExportSelectionServerFrameSchemaV11.parse({
    kind: "skipped",
    authorityEpoch: args.authorityEpoch,
    hasBinaryPayload: false,
    artifactId: args.id,
    reason: args.reason,
    title: args.title,
  });
}

export function endFrame(args: {
  readonly entries: number;
  readonly skipped: number;
  readonly authorityEpoch: string;
}): PlanFrame {
  return epicIndexExportSelectionServerFrameSchemaV11.parse({
    kind: "end",
    authorityEpoch: args.authorityEpoch,
    hasBinaryPayload: false,
    entries: args.entries,
    skipped: args.skipped,
  });
}

export function unavailablePlanFrame(): PlanFrame {
  return epicIndexExportSelectionServerFrameSchemaV11.parse({
    kind: "unavailable",
    hasBinaryPayload: false,
    reason: "notOpen",
  });
}

/** The seed a computer sends for a body whose Markdown is `markdown`. */
export function bodySeed(artifactId: string, markdown: string): Uint8Array {
  const doc = new Y.Doc();
  try {
    prosemirrorJSONToYXmlFragment(
      artifactDocumentBundle.schema,
      artifactDocumentBundle.markdownManager.parse(markdown),
      doc.getXmlFragment(artifactBodyFragmentName(artifactId)),
    );
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

export interface FakePlan {
  readonly request: EpicIndexExportSelectionOpenRequestV10;
  /** Credit grants the app has sent, one entry per grant. */
  readonly grants: ReadonlyArray<number>;
  readonly emitted: ReadonlyArray<PlanFrame>;
  readonly closed: boolean;
  /** Send one frame to the app now, without the credit window. */
  readonly emit: (frame: PlanFrame) => void;
  /** Send the frames in order, each once the app has granted credit for it. */
  readonly play: (frames: ReadonlyArray<PlanFrame>) => void;
  readonly setStatus: (status: StreamConnectionStatus) => void;
}

export interface FakeBodyRead {
  readonly artifactId: string;
  readonly request:
    | ArtifactSubscribeOpenRequestV10
    | ArtifactSubscribeOpenRequestV19;
  readonly version: SchemaVersion;
  readonly closed: boolean;
  /** How many reads of this artifact opened before this one. */
  readonly attempt: number;
  readonly emitPong: () => void;
  readonly pongSent: boolean;
  readonly emitSync: (state: "syncing" | "synced") => void;
  readonly emitDoc: (markdown: string) => Uint8Array;
  readonly emitUpdate: (update: Uint8Array) => void;
  readonly emitDocFor: (
    artifactId: string,
    authorityEpoch: string,
    markdown: string,
  ) => Uint8Array;
  readonly emitUnavailable: (code: string, terminal: boolean) => void;
  readonly closeWith: (reason: StreamCloseReason) => void;
}

export interface FakeIndexExportStreamClient {
  readonly stream: IHostStreamClient<HostStreamRpcRegistry>;
  readonly plans: ReadonlyArray<FakePlan>;
  readonly firstPlan: Promise<FakePlan>;
  readonly bodies: ReadonlyArray<FakeBodyRead>;
  /** Every `subscribe` call, by method, including the ones this fake refuses. */
  readonly opened: ReadonlyArray<string>;
  /** Answer each body read as it opens. Without it a read waits for the test. */
  readonly serveBodies: (serve: (read: FakeBodyRead) => void) => void;
  /** Play these frames on every plan that opens. */
  readonly servePlan: (frames: ReadonlyArray<PlanFrame>) => void;
  /** Serve the negotiated minor with the original credit window and grant parser. */
  readonly useLegacyPlanCredits: () => void;
  readonly setSupport: (method: string, support: StreamMethodSupport) => void;
  readonly setSchemaVersion: (
    method: string,
    version: SchemaVersion | null,
  ) => void;
  readonly setBodyNegotiatedVersion: (version: SchemaVersion) => void;
}

interface Handlers {
  frame: ServerFrameHandler | null;
  status: StatusChangeHandler | null;
}

export function createFakeIndexExportStreamClient(): FakeIndexExportStreamClient {
  const plans: PlanRecord[] = [];
  const firstPlan = Promise.withResolvers<FakePlan>();
  const bodies: BodyRecord[] = [];
  const opened: string[] = [];
  const support = new Map<string, StreamMethodSupport>([
    [EXPORT_METHOD, "supported"],
    [BODY_METHOD, "supported"],
  ]);
  const versions = new Map<string, SchemaVersion | null>([
    [EXPORT_METHOD, PLAN_VERSION],
    [BODY_METHOD, BODY_VERSION],
  ]);
  const supportListeners = new Set<() => void>();
  const closedListeners = new Set<() => void>();
  let closed = false;
  let closedReason: string | null = null;
  let bodyNegotiatedVersion: SchemaVersion | null = null;
  let bodyServer: ((read: FakeBodyRead) => void) | null = null;
  let planScript: ReadonlyArray<PlanFrame> | null = null;
  let legacyPlanCredits = false;

  interface PlanRecord extends FakePlan {
    grants: number[];
    emitted: PlanFrame[];
    closed: boolean;
  }
  interface BodyRecord extends FakeBodyRead {
    closed: boolean;
    pongSent: boolean;
  }

  function openPlan(version: SchemaVersion, raw: unknown): IStreamSession {
    const contract = Object.values(
      hostStreamRpcRegistry[EXPORT_METHOD][1].versions,
    ).find(
      ({ contract }) => contract.schemaVersion.minor === version.minor,
    )?.contract;
    if (contract === undefined)
      throw new Error(
        "The fake export client has no plan contract for that version.",
      );
    const request = contract.openRequestSchema.parse(raw);
    const handlers: Handlers = { frame: null, status: null };
    const { creditWindow, clientFrameSchema } = legacyPlanCredits
      ? hostStreamRpcRegistry[EXPORT_METHOD][1].versions[0].contract
      : contract;
    let credit: number = creditWindow;
    let pending: PlanFrame[] = [];
    const record: PlanRecord = {
      request,
      grants: [],
      emitted: [],
      closed: false,
      emit: (frame) => {
        record.emitted.push(frame);
        handlers.frame?.(contract.serverFrameSchema.parse(frame), null);
      },
      play: (frames) => {
        pending = [...pending, ...frames];
        pump();
      },
      setStatus: (status) => handlers.status?.(status, null, null, null),
    };
    function pump(): void {
      for (;;) {
        const next = pending.at(0);
        if (next === undefined) return;
        const spends = next.kind === "entry" || next.kind === "skipped";
        if (spends && credit === 0) return;
        pending = pending.slice(1);
        if (spends) credit -= 1;
        record.emit(next);
      }
    }
    plans.push(record);
    firstPlan.resolve(record);
    const script = planScript;
    if (script !== null) {
      queueMicrotask(() => record.play(script));
    }
    return {
      sendClientFrame: (envelope) => {
        const grant = clientFrameSchema.parse(envelope);
        if (credit + grant.entries > creditWindow) {
          throw new Error("The app granted credit past the export window.");
        }
        record.grants.push(grant.entries);
        credit += grant.entries;
        pump();
      },
      onServerFrame: (handler) => {
        handlers.frame = handler;
      },
      onStatusChange: (handler) => {
        handlers.status = handler;
      },
      requestReconnect: () => undefined,
      hasSentOpenRequest: () => true,
      getNegotiatedSchemaVersion: () => version,
      close: () => {
        record.closed = true;
      },
    };
  }

  function openBody(version: SchemaVersion, raw: unknown): IStreamSession {
    const contract = Object.values(
      hostStreamRpcRegistry[BODY_METHOD][1].versions,
    ).find(
      (entry) =>
        entry.contract.schemaVersion.major === version.major &&
        entry.contract.schemaVersion.minor === version.minor,
    )?.contract;
    if (contract === undefined)
      throw new Error(
        "The fake export client has no body contract for that version.",
      );
    const { onWirePayload } = prepareStreamSubscribeRequest(
      hostStreamRpcRegistry,
      BODY_METHOD,
      BODY_VERSION,
      version,
      raw,
    );
    const request = contract.openRequestSchema.parse(onWirePayload);
    const frameSchema = contract.serverFrameSchema;
    const handlers: Handlers = { frame: null, status: null };
    const attempt = bodies.filter(
      (body) => body.artifactId === request.artifactId,
    ).length;
    const emitDocFor: FakeBodyRead["emitDocFor"] = (
      artifactId,
      authorityEpoch,
      markdown,
    ) => {
      const envelope = frameSchema.parse({
        kind: "doc",
        authorityEpoch,
        artifactId,
        docGuid: `doc-${artifactId}-${attempt}`,
        stateVectorBase64: "AA==",
        hasBinaryPayload: true,
      });
      const bytes = bodySeed(artifactId, markdown);
      handlers.frame?.(envelope, bytes);
      return bytes;
    };
    const record: BodyRecord = {
      artifactId: request.artifactId,
      request,
      version,
      closed: false,
      attempt,
      pongSent: false,
      emitPong: () => {
        record.pongSent = true;
        handlers.frame?.(
          frameSchema.parse({
            kind: "pong",
            hasBinaryPayload: false,
          }),
          null,
        );
      },
      emitDoc: (markdown) =>
        emitDocFor(request.artifactId, request.authorityEpoch, markdown),
      emitDocFor,
      emitUpdate: (update) => {
        handlers.frame?.(
          frameSchema.parse({
            kind: "docUpdate",
            authorityEpoch: request.authorityEpoch,
            artifactId: request.artifactId,
            docGuid: `doc-${request.artifactId}-${attempt}`,
            hasBinaryPayload: true,
          }),
          update,
        );
      },
      emitSync: (state) => {
        handlers.frame?.(
          frameSchema.parse({
            kind: "bodySync",
            authorityEpoch: request.authorityEpoch,
            artifactId: request.artifactId,
            state,
            hasBinaryPayload: false,
          }),
          null,
        );
      },
      emitUnavailable: (code, terminal) => {
        const envelope = frameSchema.parse({
          kind: "unavailable",
          authorityEpoch: request.authorityEpoch,
          artifactId: request.artifactId,
          code,
          reason: code,
          terminal,
          hasBinaryPayload: false,
        });
        handlers.frame?.(envelope, null);
      },
      closeWith: (reason) => {
        handlers.status?.("closed", reason, null, null);
      },
    };
    bodies.push(record);
    const serve = bodyServer;
    if (serve !== null) queueMicrotask(() => serve(record));
    return {
      sendClientFrame: (frame) => {
        if (frame.kind !== "ping")
          throw new Error("Unexpected export body request.");
        queueMicrotask(record.emitPong);
      },
      onServerFrame: (handler) => {
        handlers.frame = handler;
      },
      onStatusChange: (handler) => {
        handlers.status = handler;
      },
      // A pool carrier reconnects every stream on it, the plan included.
      requestReconnect: () => {
        throw new Error(
          "A body read must reopen as a new stream, not reconnect.",
        );
      },
      hasSentOpenRequest: () => true,
      getNegotiatedSchemaVersion: () => version,
      close: () => {
        record.closed = true;
      },
    };
  }

  const stream: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribe: (method, params) => {
      opened.push(method);
      const version = versions.get(method);
      if (version?.major === 1) {
        if (method === EXPORT_METHOD) return openPlan(version, params);
        if (method === BODY_METHOD)
          return openBody(bodyNegotiatedVersion ?? version, params);
      }
      throw new Error(`The fake export client does not serve ${method}.`);
    },
    subscribeWithParamsProvider: () => {
      throw new Error("The fake export client has no params provider.");
    },
    close: (reason) => {
      if (closed) return;
      closed = true;
      closedReason = reason;
      for (const listener of [...closedListeners]) listener();
    },
    isClosed: () => closed,
    getClosedReason: () => closedReason,
    onClosed: (listener) => {
      closedListeners.add(listener);
      return () => closedListeners.delete(listener);
    },
    instanceId: "fake-index-export-stream-client",
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    isReady: () => true,
    getMethodSupport: (method) => support.get(method) ?? "unsupported",
    subscribeMethodSupport: (listener) => {
      supportListeners.add(listener);
      return () => supportListeners.delete(listener);
    },
    getMethodSchemaVersion: (method) => versions.get(method) ?? null,
    subscribeAvailabilityRecovered: () => () => undefined,
  };

  return {
    stream,
    plans,
    firstPlan: firstPlan.promise,
    bodies,
    opened,
    serveBodies: (serve) => {
      bodyServer = serve;
    },
    useLegacyPlanCredits: () => {
      legacyPlanCredits = true;
    },
    servePlan: (frames) => {
      planScript = frames;
    },
    setSupport: (method, next) => {
      support.set(method, next);
      for (const listener of [...supportListeners]) listener();
    },
    setSchemaVersion: (method, version) => {
      versions.set(method, version);
      for (const listener of [...supportListeners]) listener();
    },
    setBodyNegotiatedVersion: (version) => {
      bodyNegotiatedVersion = version;
    },
  };
}

/**
 * Serve `handle`'s export from a fake computer: the handle's host id and
 * stream client are the ones the export reads. Bodies answer with their id.
 */
export function stampIndexExportStream(
  handle: OpenEpicStoreHandle,
  hostId: string,
): FakeIndexExportStreamClient {
  const client = createFakeIndexExportStreamClient();
  handleHostIds.set(handle, hostId);
  handleStreamClients.set(handle, client.stream);
  client.serveBodies((body) => body.emitDoc(`Body of ${body.artifactId}`));
  return client;
}

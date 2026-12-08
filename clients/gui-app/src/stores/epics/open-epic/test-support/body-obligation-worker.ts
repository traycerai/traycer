import * as Y from "yjs";
import { OwedBodyWork } from "../runtime/worker/owed-body-work";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import type { FakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { createMainBridgeEndpoint } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { stubMainCallHandlers } from "@traycer-clients/shared/replica-runtime/worker/test-support/stub-main-call-handlers";
import { isMainToWorkerFrame } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  Admission,
  OwedSource,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { SendOutcome } from "@traycer-clients/shared/replica-runtime/adapter";
import {
  createOpenEpicStore,
  type EpicRuntimeBinding,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";

export interface BodyMaterializePlan {
  readonly docGuid: string | null;
  readonly attachment: string | null;
  readonly update: Uint8Array | null;
  readonly sources?: readonly (OwedSource &
    Readonly<{ sourceAttachment: string }>)[];
  readonly defer?: boolean;
  readonly recordTarget?: boolean;
}

export interface PendingBodyCall {
  readonly callId: number;
  readonly request: unknown;
}

export interface BodyObligationWorker {
  readonly materializeCalls: PendingBodyCall[];
  readonly bodyUpdateCalls: PendingBodyCall[];
  readonly endCalls: Array<
    PendingBodyCall & { readonly kind: "body/demote" | "body/release" }
  >;
  readonly workerAcceptedEnds: number[];
  readonly targetsByAttachment: Map<string, Y.Doc>;
  queueMaterialize(plan: BodyMaterializePlan): void;
  deferNextMaterializeReply(): void;
  replyMaterialize(index: number): void;
  respondBodyUpdate(
    index: number,
    answer: { readonly outcome: SendOutcome; readonly admission: Admission },
  ): void;
  respondEnd(index: number, answer: unknown): void;
  acceptEndAtWorker(index: number): void;
  applyUpdateToTarget(index: number): void;
  destroy(): void;
}

export type BodyStoreHandle = OpenEpicStoreHandle;

export function openBodyObligationStore(
  pair: FakeBridgePair,
  epicId: string,
): { readonly handle: BodyStoreHandle } {
  const main = createMainBridgeEndpoint(pair.main, stubMainCallHandlers({}));
  const binding: EpicRuntimeBinding = {
    port: main,
    command: () => {},
    awarenessOut: () => {},
    currentUser: () => {},
    detach: () => {},
    dispose: () => {},
  };
  const handle = createOpenEpicStore({
    epicId,
    userId: null,
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: binding,
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId,
      environment: createRendererRuntimeEnvironment(),
    }),
  });
  const work = new Map<string, OwedBodyWork>();
  handle.bindOwedBodyWork?.((artifactId) => {
    const existing = work.get(artifactId);
    if (existing !== undefined) return existing;
    const created = new OwedBodyWork();
    work.set(artifactId, created);
    return created;
  });
  handle.store.setState({
    hostTransportStatus: "open",
    recordsTransportStatus: "open",
    snapshotLoaded: true,
    hasConnectedOnce: true,
  });
  return { handle };
}

/** A valid empty seed for named lane bodies whose fixture only needs a resident doc. */
export function emptyBodyUpdate(artifactId: string): Uint8Array {
  const doc = new Y.Doc();
  doc.getXmlFragment(artifactBodyFragmentName(artifactId));
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

/** A body seed whose content can be read through the same fragment as the editor. */
export function bodyUpdateWithText(
  artifactId: string,
  text: string,
): Uint8Array {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return update;
}

export function createBodyObligationWorker(
  pair: FakeBridgePair,
): BodyObligationWorker {
  let nextHold = 0;
  let nextAttachment = 0;
  let deferNextMaterialize = false;
  const materializePlans: BodyMaterializePlan[] = [];
  const materializeCalls: PendingBodyCall[] = [];
  const pendingMaterializeReplies: Array<() => void> = [];
  const bodyUpdateCalls: PendingBodyCall[] = [];
  const endCalls: Array<
    PendingBodyCall & { readonly kind: "body/demote" | "body/release" }
  > = [];
  const workerAcceptedEnds: number[] = [];
  const targetsByAttachment = new Map<string, Y.Doc>();

  const postResult = (callId: number, value: unknown): void => {
    pair.worker.post(
      {
        frame: "result",
        callId,
        result: { outcome: "ok", value },
      },
      [],
    );
  };

  const unsubscribe = pair.worker.subscribe((message) => {
    if (!isMainToWorkerFrame(message) || message.frame !== "call") return;
    const { callId, call } = message;
    if (call.kind === "body/materialize") {
      materializeCalls.push({ callId, request: call.request });
      const request = call.request as typeof call.request & {
        readonly artifactId: string;
      };
      const plan = materializePlans.shift() ?? {
        docGuid: `guid-${request.artifactId}`,
        attachment: `attachment-${++nextAttachment}`,
        update: emptyBodyUpdate(request.artifactId),
      };
      const hold = `hold-${++nextHold}`;
      if (
        plan.recordTarget !== false &&
        plan.update !== null &&
        plan.attachment !== null
      ) {
        const target = new Y.Doc();
        Y.applyUpdate(target, plan.update);
        targetsByAttachment.set(plan.attachment, target);
      }
      const reply = (): void => {
        postResult(callId, {
          docKey: request.artifactId,
          update: plan.update,
          docGuid: plan.docGuid,
          seedMode: "full",
          hostStateVector: null,
          awarenessFrames: [],
          hold,
          ...(plan.docGuid === null || plan.update === null
            ? {}
            : {
                attachment: plan.attachment,
                sources: plan.sources ?? [],
              }),
        });
      };
      const defer = plan.defer === true || deferNextMaterialize;
      deferNextMaterialize = false;
      if (defer) pendingMaterializeReplies.push(reply);
      else reply();
      return;
    }
    if (call.kind === "body/update") {
      bodyUpdateCalls.push({ callId, request: call.request });
      return;
    }
    if (call.kind === "body/demote" || call.kind === "body/release") {
      endCalls.push({ callId, request: call.request, kind: call.kind });
    }
  });

  return {
    materializeCalls,
    bodyUpdateCalls,
    endCalls,
    workerAcceptedEnds,
    targetsByAttachment,
    queueMaterialize(plan): void {
      materializePlans.push(plan);
    },
    deferNextMaterializeReply(): void {
      deferNextMaterialize = true;
    },
    replyMaterialize(index: number): void {
      const reply = pendingMaterializeReplies.splice(index, 1).at(0);
      if (reply === undefined) {
        throw new Error("no body/materialize reply is held");
      }
      reply();
    },
    respondBodyUpdate(index, answer): void {
      const call = bodyUpdateCalls.at(index);
      if (call === undefined) {
        throw new Error(`no body/update call at index ${index}`);
      }
      postResult(call.callId, answer);
    },
    respondEnd(index, answer): void {
      const call = endCalls.at(index);
      if (call === undefined) throw new Error(`no end call at index ${index}`);
      postResult(call.callId, answer);
    },
    acceptEndAtWorker(index): void {
      if (endCalls.at(index) === undefined) {
        throw new Error(`no end call at index ${index}`);
      }
      workerAcceptedEnds.push(index);
    },
    applyUpdateToTarget(index): void {
      const call = bodyUpdateCalls.at(index);
      if (call === undefined) {
        throw new Error(`no body/update call at index ${index}`);
      }
      const request = call.request as {
        readonly attachment?: string;
        readonly update?: Uint8Array;
        readonly replay?: {
          readonly target?: { readonly attachment?: string };
        };
        readonly completion?: {
          readonly target?: { readonly attachment?: string };
        };
      };
      const attachment =
        request.replay?.target?.attachment ??
        request.completion?.target?.attachment ??
        request.attachment;
      if (attachment === undefined || request.update === undefined) {
        throw new Error("body/update did not name its target and bytes");
      }
      const target = targetsByAttachment.get(attachment);
      if (target === undefined) {
        throw new Error(`no target document for ${attachment}`);
      }
      if (request.update.byteLength > 0) Y.applyUpdate(target, request.update);
    },
    destroy(): void {
      unsubscribe();
      for (const target of targetsByAttachment.values()) target.destroy();
      targetsByAttachment.clear();
    },
  };
}

export function bodyTextInDoc(doc: Y.Doc, artifactId: string): string {
  return JSON.stringify(
    doc.getXmlFragment(artifactBodyFragmentName(artifactId)).toJSON(),
  );
}

/**
 * The task peer behind a tile test's session requester: what it holds, which
 * object reads wait at a gate or are joined, the reads it received, and the
 * heads the index confirms or the serving computer holds.
 */
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { FakeIndexEntry } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import type {
  EpicIndexContentRefs,
  EpicIndexLocalContentRefs,
  EpicIndexLocalObjectRef,
} from "@traycer/protocol/host/epic/index-subscribe";
import {
  epicReadArtifactObjectRequestSchema,
  type EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostDispatchIsCurrent } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type { JoiningReadArtifactObject } from "@/lib/host/test-support/joining-read-artifact-object";
import type { HostRpcRegistry } from "@/lib/host";
import type { ArtifactDocumentOptions } from "@/lib/sandbox/artifact-serving/artifact-document";

/** The page document a served artifact is wrapped in. */
export const DOCUMENT_OPTIONS: ArtifactDocumentOptions = {
  policySource: "traycer-sandbox:",
  csp: null,
  nonce: "n-1",
  shortcuts: [],
  theme: {
    appliesToRoot: true,
    colorScheme: "dark",
    background: null,
    variables: {},
  },
};

export const PAGE_MARKER = "traycer-own-page";
export const PAGE_BYTES = new TextEncoder().encode(
  `<html><body>${PAGE_MARKER}</body></html>`,
);

export const sessionReads: Array<{
  readonly epicId: string;
  readonly sha256: string;
  readonly offset: number;
  readonly length: number;
}> = [];

/** What the task peer holds, by object; anything else is a page. */
export const payloads = new Map<string, Uint8Array>();
/** Objects the peer answers `unavailable`, with the reason. */
export const refused = new Map<string, "missing" | "failed">();
/** While set, a path ask waits here before the client sends it, as a queued one does. */
export const dispatchHold: {
  gate: Promise<void> | null;
  readonly sending: Array<Promise<unknown>>;
} = { gate: null, sending: [] };
/** While set, byte reads go through a real request coordinator, which joins identical queued reads. */
export const joining: {
  route: JoiningReadArtifactObject | null;
} = { route: null };
/** Objects whose read is checked at dispatch, after its gate, as a queued request is. */
export const queuedDispatch = new Set<string>();
/** Settles when a queued read of the object is withdrawn at dispatch. */
export const withdrawals = new Map<string, () => void>();
/** A read of an object waits here until its gate opens. */
export const gates = new Map<
  string,
  { readonly gate: Promise<void>; readonly arrived: () => void }
>();

function base64(bytes: Uint8Array): string {
  // In chunks: spreading a large array into one call overflows the stack.
  let binary = "";
  for (let at = 0; at < bytes.length; at += 8192)
    binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
  return btoa(binary);
}

export function bytesOf(sha256: string): Uint8Array {
  return payloads.get(sha256) ?? PAGE_BYTES;
}

/**
 * Holds every read of `sha256` made from now until `open()`; `received`
 * settles when the first held request reaches a session requester.
 */
export function holdReadsOf(sha256: string): {
  readonly open: () => void;
  readonly received: Promise<void>;
} {
  let open: () => void = () => undefined;
  let arrived: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const received = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  gates.set(sha256, { gate, arrived });
  return { open, received };
}

function dispatchSignalOf(options: unknown): object | null {
  return typeof options === "object" &&
    options !== null &&
    "dispatchSignal" in options &&
    typeof options.dispatchSignal === "object"
    ? options.dispatchSignal
    : null;
}

/** The task session's requester: byte reads are scripted, all else is the fake's. */
export function sessionRequester(
  original: HostClient<HostRpcRegistry>,
  reads: typeof sessionReads,
): HostClient<HostRpcRegistry> {
  return new Proxy(original, {
    get: (target, property, receiver) => {
      const value: unknown = Reflect.get(target, property, receiver);
      if (property !== "requestWithOptions" || typeof value !== "function")
        return value;
      return (method: string, params: unknown, options: unknown): unknown => {
        if (method !== "epic.readArtifactObject") {
          const held = dispatchHold.gate;
          if (method !== "epic.index.resolvePaths" || held === null)
            return Reflect.apply(value, target, [method, params, options]);
          const sending = held.then((): unknown =>
            Reflect.apply(value, target, [method, params, options]),
          );
          dispatchHold.sending.push(sending);
          return sending;
        }
        const request = epicReadArtifactObjectRequestSchema.parse(params);
        if (request.want.kind !== "range") {
          throw new Error("expected a range read");
        }
        const { offset, length } = request.want;
        reads.push({
          epicId: request.epicId,
          sha256: request.sha256,
          offset,
          length,
        });
        const answer = async (): Promise<EpicReadArtifactObjectResponse> => {
          const held = gates.get(request.sha256);
          held?.arrived();
          await held?.gate;
          if (
            queuedDispatch.has(request.sha256) &&
            !hostDispatchIsCurrent(dispatchSignalOf(options))
          ) {
            withdrawals.get(request.sha256)?.();
            throw new HostRequestAbortedError({
              message: "withdrawn before dispatch",
              requestId: "queued",
              method,
              mayHaveDispatched: false,
            });
          }
          const reason = refused.get(request.sha256);
          if (reason !== undefined) return { kind: "unavailable", reason };
          const all = bytesOf(request.sha256);
          return {
            kind: "bytes",
            bytesBase64: base64(all.slice(offset, offset + length)),
            offset,
            totalBytes: all.length,
            mediaType: "application/octet-stream",
          };
        };
        return joining.route === null
          ? answer()
          : joining.route(request, undefined, answer);
      };
    },
  });
}

export function objectRef<Status extends EpicIndexLocalObjectRef["status"]>(
  sha256: string,
  mediaType: string,
  status: Status,
): Omit<EpicIndexLocalObjectRef, "status"> & { readonly status: Status } {
  return { sha256, byteLength: bytesOf(sha256).length, mediaType, status };
}

/** A head naming `files` (path to object), as the index confirms it. */
export function confirmedHead(
  files: Record<string, string>,
  capturedAt: number,
): EpicIndexContentRefs {
  return {
    refs: "head",
    head: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, sha]) => [
          path,
          objectRef(
            sha,
            path.endsWith(".js") ? "text/javascript" : "text/html",
            "published",
          ),
        ]),
      ),
      capturedAt,
    },
  };
}

/** The same kind of head as the serving computer holds it before Traycer cloud accepts it. */
export function localHead(
  files: Record<string, string>,
): EpicIndexLocalContentRefs {
  return {
    refs: "head",
    head: {
      files: Object.fromEntries(
        Object.entries(files).map(([path, sha]) => [
          path,
          objectRef(sha, "text/html", "unknown"),
        ]),
      ),
      capturedAt: null,
    },
  };
}

export interface PlacedFields {
  readonly id: string;
  readonly kind: "html" | "file" | "spec" | "canvas";
  readonly folderName: string;
  readonly layout: "folder" | "file";
  readonly relativePath: string | null;
  readonly parentId: string | null;
}

export function placed(
  fields: PlacedFields,
  content: EpicIndexContentRefs | null,
): FakeIndexEntry {
  const base = entryOf(fields.id, {
    kind: fields.kind,
    title: fields.id === "page" ? "Report" : fields.id,
    parentId: fields.parentId,
    relativePath: fields.relativePath,
  });
  return {
    artifact: {
      ...base.artifact,
      folderName: fields.folderName,
      layout: fields.layout,
    },
    content,
  };
}

/** Clears everything the peer holds, scripts and has received. */
export function resetSessionReads(): void {
  sessionReads.length = 0;
  payloads.clear();
  refused.clear();
  gates.clear();
  queuedDispatch.clear();
  joining.route = null;
  dispatchHold.gate = null;
  dispatchHold.sending.length = 0;
  withdrawals.clear();
}

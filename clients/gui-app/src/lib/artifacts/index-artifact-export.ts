import { artifactDocumentBundle } from "@/editor-core";
import { abortCauseOf } from "@traycer-clients/shared/auth/request-abort";
import type { IStreamClient } from "@traycer-clients/shared/host-transport/i-stream-client";
import type {
  IStreamSession,
  StreamCloseReason,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import { ARTIFACT_SUBSCRIBE_BODY_MOVED_MINOR } from "@traycer/protocol/host/epic/artifact-subscribe";
import {
  type EpicIndexExportSelectionOpenRequestV10,
  type EpicIndexExportSelectionServerFrameV11,
} from "@traycer/protocol/host/epic/index-export";
import {
  hostStreamRpcRegistry,
  type HostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import * as Y from "yjs";
import { displayTitle } from "@/lib/display-title";
import { mapWithConcurrency } from "@/lib/map-with-concurrency";
import { waitUnlessAborted } from "@/lib/wait-unless-aborted";
import {
  serializeArtifactMarkdown,
  type ArtifactExportFormat,
  type ArtifactExportSource,
} from "./artifact-export";

export const INDEX_EXPORT_METHOD = "epic.index.exportSelection";
const BODY_METHOD = "artifact.subscribe";
const BODY_MOVED = Symbol("bodyMoved");
const BODY_RETRY = Symbol("bodyRetry");
const PARALLEL_BODY_READS = 2;

export class ArtifactExportReadDeferred extends Error {
  constructor() {
    super("The export was interrupted.");
  }
}

/** The peer answered that it cannot build a plan yet. */
export class ArtifactExportPlanUnavailable extends ArtifactExportReadDeferred {}

type ExportFrame = EpicIndexExportSelectionServerFrameV11;
type ExportEntry = Extract<ExportFrame, { kind: "entry" }>;
type ExportBodyIdentity = Pick<ExportEntry, "artifactId" | "authorityEpoch">;
type ExportStreamClient = IStreamClient<HostStreamRpcRegistry>;
type PlanVersions =
  HostStreamRpcRegistry[typeof INDEX_EXPORT_METHOD][1]["versions"];
const PLAN_VERSIONS: Readonly<
  Partial<Record<number, PlanVersions[keyof PlanVersions]>>
> = hostStreamRpcRegistry[INDEX_EXPORT_METHOD][1].versions;
type BodyVersions = HostStreamRpcRegistry[typeof BODY_METHOD][1]["versions"];
const BODY_VERSIONS: Readonly<
  Partial<Record<number, BodyVersions[keyof BodyVersions]>>
> = hostStreamRpcRegistry[BODY_METHOD][1].versions;

export function supportsCurrentExportBody(
  version: SchemaVersion | null,
): boolean {
  // Below @1.2 a body can still be served from the room it moved out of.
  return (
    version?.major === 1 && version.minor >= ARTIFACT_SUBSCRIBE_BODY_MOVED_MINOR
  );
}

export interface IndexedArtifactExport {
  readonly artifacts: readonly ArtifactExportSource[];
  readonly planned: number;
  readonly read: number;
  readonly skipped: number;
}

interface OpenExportPlan {
  readonly frames: ReadableStream<ExportFrame>;
  readonly credit: () => void;
  readonly close: () => void;
}

function interrupted(): Error {
  return new Error("The export was interrupted.");
}

function accessEnded(reason: StreamCloseReason | null): boolean {
  if (reason?.kind !== "fatalError") return false;
  return (
    reason.signInVerdict !== null ||
    reason.details.code === "UNAUTHORIZED" ||
    reason.details.code === "FORBIDDEN" ||
    reason.details.code === "NOT_FOUND"
  );
}

function openPlan(
  client: ExportStreamClient,
  request: EpicIndexExportSelectionOpenRequestV10,
  authorityEpoch: string,
  abort: AbortController,
): OpenExportPlan {
  abort.signal.throwIfAborted();
  const session = client.subscribe(INDEX_EXPORT_METHOD, request);
  let open = true;
  let credits: number | null = null;
  let receivedEntries = false;
  const close = (): void => {
    if (!open) return;
    open = false;
    session.close();
  };

  const frames = new ReadableStream<ExportFrame>({
    start(controller) {
      const fail = (error: Error): void => {
        if (!open) return;
        close();
        controller.error(error);
        abort.abort(error);
      };
      abort.signal.addEventListener("abort", () => fail(interrupted()), {
        once: true,
      });
      session.onServerFrame((envelope, bytes) => {
        if (!open) return;
        const version = session.getNegotiatedSchemaVersion();
        const contract =
          version?.major === 1
            ? PLAN_VERSIONS[version.minor]?.contract
            : undefined;
        if (contract === undefined || bytes !== null) {
          fail(interrupted());
          return;
        }
        const parsed = contract.serverFrameSchema.safeParse(envelope);
        if (!parsed.success) {
          fail(interrupted());
          return;
        }
        const frame = parsed.data;
        if (
          frame.kind !== "unavailable" &&
          frame.authorityEpoch !== authorityEpoch
        ) {
          fail(interrupted());
          return;
        }
        if (frame.kind === "unavailable" && receivedEntries) {
          fail(interrupted());
          return;
        }
        if (frame.kind === "end" || frame.kind === "unavailable") {
          controller.enqueue(frame);
          controller.close();
          close();
          return;
        }
        credits ??= contract.creditWindow;
        if (credits === 0) {
          fail(interrupted());
          return;
        }
        receivedEntries = true;
        credits -= 1;
        controller.enqueue(frame);
      });
      session.onStatusChange((status) => {
        // Re-declaring a sent plan would capture a different publication.
        if (status === "closed") fail(interrupted());
        if (status === "reconnecting" && session.hasSentOpenRequest())
          fail(new ArtifactExportReadDeferred());
      });
    },
    cancel: close,
  });
  return {
    frames,
    credit: () => {
      if (!open || credits === null) return;
      credits += 1;
      session.sendClientFrame(
        { kind: "credit", entries: 1, hasBinaryPayload: false },
        null,
      );
    },
    close,
  };
}

interface BodyReadOptions {
  signal: AbortSignal;
  park: () => boolean;
  format: ArtifactExportFormat | undefined;
}

async function readBody(
  client: ExportStreamClient,
  entry: ExportBodyIdentity & { readonly epicId: string },
  options: BodyReadOptions,
): Promise<string | null | typeof BODY_RETRY> {
  const request = { ...entry, identityGuard: null };
  const open = (): Promise<BodyRead> => {
    options.signal.throwIfAborted();
    if (!supportsCurrentExportBody(client.getMethodSchemaVersion(BODY_METHOD)))
      return Promise.resolve(null);
    return waitForBody(client.subscribe(BODY_METHOD, request), entry, options);
  };
  const first = await open();
  if (first !== BODY_MOVED) return first;
  // Open a new logical body stream. Reconnecting a mux session would
  // interrupt the still-open frozen plan on the same carrier.
  const reopened = await open();
  return reopened === BODY_MOVED ? null : reopened;
}

type BodyRead = string | null | typeof BODY_MOVED | typeof BODY_RETRY;

function waitForBody(
  session: IStreamSession,
  entry: ExportBodyIdentity,
  { signal, park, format }: BodyReadOptions,
): Promise<BodyRead> {
  const result = Promise.withResolvers<BodyRead>();
  let doc: Y.Doc | null = null;
  let sync: "syncing" | "synced" | null = null;
  let pings = 0;
  let pongs = 0;
  const finish = () => {
    if (doc === null || sync === "syncing" || pongs !== pings) return;
    try {
      const fragment = doc.getXmlFragment(
        artifactBodyFragmentName(entry.artifactId),
      );
      result.resolve(
        format === "pdf"
          ? JSON.stringify(artifactDocumentBundle.snapshot(fragment))
          : serializeArtifactMarkdown(fragment),
      );
    } catch {
      result.resolve(null);
    }
  };
  const clearBody = () => {
    doc?.destroy();
    doc = null;
  };
  const useSeed = (
    docGuid: string,
    bytes: Uint8Array | null,
    seededFromOffer: true | undefined,
  ) => {
    if (bytes === null || seededFromOffer === true) {
      result.resolve(null);
      return;
    }
    clearBody();
    doc = new Y.Doc({ guid: docGuid });
    Y.applyUpdate(doc, bytes);
    // The host can send bodySync immediately after the seed. Its pong
    // comes after those initial frames even for a local-only body.
    pings++;
    session.sendClientFrame({ kind: "ping", hasBinaryPayload: false }, null);
  };
  const applyDelta = (docGuid: string, bytes: Uint8Array | null) => {
    if (bytes !== null && doc?.guid === docGuid) Y.applyUpdate(doc, bytes);
  };
  const waitForAvailability = () => {
    if (!park()) result.resolve(BODY_RETRY);
  };
  const unavailable = (code: string, terminal: boolean) => {
    clearBody();
    sync = null;
    if (code === "staleAuthorityEpoch") result.reject(interrupted());
    else if (code === "bodyMoved") result.resolve(BODY_MOVED);
    else if (terminal) result.resolve(null);
    else waitForAvailability();
  };
  const onAbort = (): void => result.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  session.onStatusChange((status, reason) => {
    if (status === "reconnecting" && session.hasSentOpenRequest())
      result.reject(new ArtifactExportReadDeferred());
    if (status !== "closed") return;
    if (accessEnded(reason)) result.reject(interrupted());
    else result.resolve(null);
  });
  session.onServerFrame((envelope, bytes) => {
    if (signal.aborted) return;
    const version = session.getNegotiatedSchemaVersion();
    if (version === null) {
      result.resolve(null);
      return;
    }
    if (!supportsCurrentExportBody(version)) {
      // A downgrade after admission can carry a stale-authority refusal.
      result.reject(interrupted());
      return;
    }
    const parsed =
      BODY_VERSIONS[version.minor]?.contract.serverFrameSchema.safeParse(
        envelope,
      );
    if (parsed?.success !== true) {
      result.resolve(null);
      return;
    }
    const frame = parsed.data;
    if (frame.kind === "pong") {
      pongs = Math.min(pongs + 1, pings);
      finish();
      return;
    }
    if (frame.artifactId !== entry.artifactId) {
      result.resolve(null);
      return;
    }
    if (frame.authorityEpoch !== entry.authorityEpoch) {
      result.reject(interrupted());
      return;
    }
    if (frame.kind === "unavailable") {
      unavailable(frame.code, frame.terminal);
      return;
    }
    if (frame.kind === "bodySync") {
      sync = frame.state;
      if (sync === "syncing") waitForAvailability();
      else finish();
      return;
    }
    try {
      if (frame.kind === "doc")
        useSeed(frame.docGuid, bytes, frame.seededFromOffer);
      else if (frame.kind === "docUpdate") applyDelta(frame.docGuid, bytes);
    } catch {
      result.resolve(null);
    }
  });
  if (signal.aborted) onAbort();
  return result.promise.finally(() => {
    signal.removeEventListener("abort", onAbort);
    clearBody();
    session.close();
  });
}

type BeforeExportBody = (
  artifactId: string,
  signal: AbortSignal,
) => Promise<void> | undefined;

type RememberExportProgress = (
  readProgress: () => IndexedArtifactExport | null,
) => void;

export async function readArtifactExportBodies({
  client,
  format,
  epicId,
  authorityEpoch,
  sources,
  planSkips,
  shouldSkipBody,
  beforeBody,
  rememberProgress,
  signal,
}: {
  readonly client: ExportStreamClient;
  readonly format?: ArtifactExportFormat;
  readonly epicId: string;
  readonly authorityEpoch: string;
  readonly sources: ReadonlyArray<Omit<ArtifactExportSource, "markdown">>;
  readonly planSkips: number;
  readonly shouldSkipBody?: (artifactId: string) => boolean;
  readonly beforeBody: BeforeExportBody | undefined;
  readonly rememberProgress: RememberExportProgress | undefined;
  readonly signal: AbortSignal;
}): Promise<IndexedArtifactExport> {
  const artifacts: ArtifactExportSource[] = sources.map((source) => ({
    ...source,
    markdown: null,
  }));
  let read = 0;
  const result = (): IndexedArtifactExport => ({
    artifacts,
    planned: artifacts.length,
    read,
    skipped: planSkips + artifacts.length - read,
  });

  const abort = new AbortController();
  const bodySignal = AbortSignal.any([signal, abort.signal]);
  const parked = new Set<Promise<void>>();
  const entries = sources.map((source, index) => ({ source, index }));
  const pending = new Set<(typeof entries)[number]>();

  const readEntry = (entry: (typeof entries)[number]): Promise<boolean> => {
    const { source, index } = entry;
    const slot = Promise.withResolvers<boolean>();
    const park = (): boolean => {
      if (parked.has(task)) return true;
      if (parked.size >= PARALLEL_BODY_READS) return false;
      parked.add(task);
      slot.resolve(true);
      return true;
    };
    const task: Promise<void> = Promise.resolve()
      .then(async () => {
        bodySignal.throwIfAborted();
        if (beforeBody !== undefined) {
          const excess = new AbortController();
          const delivery = beforeBody(
            source.id,
            AbortSignal.any([bodySignal, excess.signal]),
          );
          if (delivery !== undefined) {
            if (!park()) excess.abort();
            await delivery.catch((error: unknown) => {
              if (!excess.signal.aborted || error !== excess.signal.reason) {
                throw error;
              }
            });
            bodySignal.throwIfAborted();
            // Requeue once the edits reach the computer so the body open
            // still takes a turn in the active read pool.
            pending.add(entry);
            return;
          }
        }
        if (shouldSkipBody?.(source.id) === true) return;
        const body = await readBody(
          client,
          { epicId, artifactId: source.id, authorityEpoch },
          { signal: bodySignal, park, format },
        );
        bodySignal.throwIfAborted();
        if (body === BODY_RETRY) {
          pending.add(entry);
        } else if (body !== null) {
          artifacts[index] =
            format === "pdf"
              ? { ...source, markdown: null, pdfBody: body }
              : { ...source, markdown: body };
          read += 1;
          rememberProgress?.(result);
        }
      })
      .catch((error: unknown) => abort.abort(error))
      .finally(() => {
        parked.delete(task);
      });
    return Promise.race([task.then(() => false), slot.promise]);
  };

  const waitForRetry = async (delayMs: number): Promise<boolean> => {
    const pause = new AbortController();
    try {
      return await Promise.race([
        Promise.race(parked).then(() => false),
        waitUnlessAborted(
          delayMs,
          AbortSignal.any([bodySignal, pause.signal]),
          "The export was interrupted.",
        ).then(() => true),
      ]);
    } finally {
      pause.abort();
    }
  };

  try {
    await mapWithConcurrency(entries, PARALLEL_BODY_READS, readEntry);
    let retryDelayMs = 1_000;
    while (pending.size > 0 || parked.size > 0) {
      bodySignal.throwIfAborted();
      if (pending.size === 0) {
        await Promise.race(parked);
        continue;
      }
      const retryWhileFull =
        parked.size >= PARALLEL_BODY_READS &&
        (await waitForRetry(retryDelayMs));
      bodySignal.throwIfAborted();
      if (retryWhileFull) retryDelayMs = Math.min(retryDelayMs * 2, 4_000);
      // Closed overflow reads cannot signal readiness. Revisit them on
      // the backoff, or refill freed places when a parked read finishes.
      const round = [...pending];
      let next = 0;
      let stop = false;
      const visit = async (): Promise<void> => {
        while (
          !stop &&
          next < round.length &&
          (retryWhileFull || parked.size < PARALLEL_BODY_READS)
        ) {
          const entry = round[next++];
          pending.delete(entry);
          const parkedEntry = await readEntry(entry);
          bodySignal.throwIfAborted();
          if (retryWhileFull && parkedEntry) stop = true;
        }
      };
      await Promise.all(Array.from({ length: PARALLEL_BODY_READS }, visit));
    }
    bodySignal.throwIfAborted();
    return result();
  } finally {
    abort.abort();
  }
}

export async function readIndexedArtifactExport(args: {
  readonly client: ExportStreamClient;
  readonly format?: ArtifactExportFormat;
  readonly request: EpicIndexExportSelectionOpenRequestV10;
  readonly authorityEpoch: string;
  readonly beforeBody?: BeforeExportBody;
  readonly sawLocalEdit?: (artifactId: string) => boolean;
  readonly notePlanProgress?: (rows: number) => void;
  readonly rememberProgress?: RememberExportProgress;
  readonly signal: AbortSignal;
}): Promise<IndexedArtifactExport> {
  const {
    client,
    request,
    authorityEpoch,
    signal,
    beforeBody,
    sawLocalEdit,
    notePlanProgress,
    rememberProgress,
  } = args;
  signal.throwIfAborted();
  const abort = new AbortController();
  const cancel = (): void =>
    abort.abort(
      signal.reason instanceof ArtifactExportReadDeferred ||
        abortCauseOf(signal.reason) === "timeout"
        ? signal.reason
        : interrupted(),
    );
  signal.addEventListener("abort", cancel, { once: true });
  const seen = new Set<string>();
  const planned = new Set<string>();
  const skipBodyIds = new Set<string>();
  const sources: Array<Omit<ArtifactExportSource, "markdown">> = [];
  let planSkips = 0;
  let plan: OpenExportPlan | null = null;
  try {
    plan = openPlan(client, request, authorityEpoch, abort);
    const reader = plan.frames.getReader();
    for (;;) {
      const { done, value: frame } = await reader.read();
      abort.signal.throwIfAborted();
      if (done) throw interrupted();
      if (frame.kind === "unavailable")
        throw new ArtifactExportPlanUnavailable();
      if (frame.kind === "end") {
        if (frame.entries !== sources.length || frame.skipped !== planSkips)
          throw interrupted();
        return await readArtifactExportBodies({
          client,
          format: args.format ?? "markdown",
          epicId: request.epicId,
          authorityEpoch,
          sources,
          planSkips,
          shouldSkipBody: (id) =>
            skipBodyIds.has(id) && sawLocalEdit?.(id) !== true,
          beforeBody,
          rememberProgress,
          signal: abort.signal,
        });
      }
      if (seen.has(frame.artifactId)) throw interrupted();
      seen.add(frame.artifactId);
      if (frame.kind === "skipped") {
        planSkips += 1;
      } else {
        if (frame.parentId !== null && !planned.has(frame.parentId))
          throw interrupted();
        planned.add(frame.artifactId);
        if (frame.hasSavedText === false) skipBodyIds.add(frame.artifactId);
        sources.push({
          id: frame.artifactId,
          title: displayTitle(frame.title, frame.artifactKind),
          parentId: frame.parentId,
        });
      }
      notePlanProgress?.(seen.size);
      plan.credit();
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    plan?.close();
    cancel();
  }
}

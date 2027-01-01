import {
  ARTIFACT_OBJECT_SPAN_BYTES,
  isSandboxArtifactRepresentationId,
  type SandboxArtifactSpan,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import { isRecord } from "@/lib/editor/prosemirror-json";

/**
 * How many reads one channel may have open. The app answers a read above it
 * with `unavailable`, 503, straight away and with no `ack`.
 */
export const MAX_OPEN_READS = 512;

/**
 * What the starter page tells the app. `starter-ready` comes again each time
 * the worker had to be registered again: a new worker holds no channel.
 */
export type StarterMessage =
  | { readonly kind: "starter-ready" }
  | {
      readonly kind: "starter-failed";
      readonly reason: "unsupported" | "failed";
    }
  | { readonly kind: "port-adopted"; readonly mountId: string }
  | { readonly kind: "need-port"; readonly mountId: string };

/**
 * Travels from the app to the starter and on to the worker, each time with one
 * end of a `MessageChannel` as its only transferred port. That channel serves
 * this mount alone; the mount is never named on it again.
 */
export interface PortMessage {
  readonly kind: "port";
  readonly mountId: string;
}

/** A read's id counts only inside the channel it came on. */
export type WorkerReadMessage =
  | {
      readonly kind: "read";
      readonly id: string;
      readonly path: string;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly kind: "cancel"; readonly id: string };

/** A read may be answered without an `ack` before it. */
export type AppReadMessage =
  | { readonly kind: "ack"; readonly id: string }
  | (SandboxArtifactSpan & { readonly id: string });

/**
 * Every message between the app, the starter page and the worker. The app and
 * the pages site are deployed on their own, so an open tab can be older than
 * the site: a change that tab would not understand needs a new version folder
 * (`vite/artifact-pages.ts`), never a change in place.
 */
type ArtifactPagesMessage =
  | StarterMessage
  | PortMessage
  | WorkerReadMessage
  | AppReadMessage;

function isMountId(value: unknown): boolean {
  return typeof value === "string" && /^[a-z0-9]+$/.test(value);
}

function isReadId(value: unknown): boolean {
  return typeof value === "string" && value.length >= 1 && value.length <= 64;
}

function isByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSpanLength(value: unknown): boolean {
  return (
    isByteCount(value) && value >= 1 && value <= ARTIFACT_OBJECT_SPAN_BYTES
  );
}

function isText(value: unknown): boolean {
  return typeof value === "string";
}

type FieldCheck = (value: unknown) => boolean;

/** One check for every field of every message; the type holds it complete. */
const FIELD_CHECKS: {
  readonly [Kind in ArtifactPagesMessage["kind"]]: {
    readonly [
      Field in Exclude<
        keyof Extract<ArtifactPagesMessage, { kind: Kind }>,
        "kind"
      >
    ]: FieldCheck;
  };
} = {
  "starter-ready": {},
  "starter-failed": {
    reason: (value) => value === "unsupported" || value === "failed",
  },
  "port-adopted": { mountId: isMountId },
  "need-port": { mountId: isMountId },
  port: { mountId: isMountId },
  read: {
    id: isReadId,
    path: isText,
    offset: isByteCount,
    length: isSpanLength,
  },
  cancel: { id: isReadId },
  ack: { id: isReadId },
  bytes: {
    id: isReadId,
    bytes: (value) => value instanceof Uint8Array,
    offset: isByteCount,
    totalBytes: isByteCount,
    mediaType: isText,
    representationId: isSandboxArtifactRepresentationId,
  },
  unavailable: {
    id: isReadId,
    reason: isText,
    status: (value) => value === 404 || value === 503,
  },
};

const CHECKS_BY_KIND: ReadonlyMap<
  unknown,
  Readonly<Record<string, FieldCheck>>
> = new Map(Object.entries(FIELD_CHECKS));

function isArtifactPagesMessage(value: unknown): value is ArtifactPagesMessage {
  if (!isRecord(value)) return false;
  const checks = CHECKS_BY_KIND.get(value.kind);
  return (
    checks !== undefined &&
    Object.entries(checks).every(([field, fits]) => fits(value[field]))
  );
}

/**
 * Reads a message from any side; `null` for one that does not fit, which the
 * receiver drops. The app reads its channels with this too, and a page can
 * take hold of a channel, so every field is checked.
 */
export function readArtifactPagesMessage(
  value: unknown,
): ArtifactPagesMessage | null {
  return isArtifactPagesMessage(value) ? value : null;
}

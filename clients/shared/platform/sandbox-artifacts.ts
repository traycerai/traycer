import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { Disposable } from "./uri-callback";

/**
 * How many object bytes one host read asks for, and how large a span a
 * native shell's protocol handler asks the renderer for.
 *
 * Each read is one `epic.readArtifactObject` unary whose reply carries the
 * bytes as base64 JSON, and on a remote host that reply crosses the relay
 * under the 30 s unary deadline. At the host's 4 MiB range ceiling a reply
 * was 5.6 MB on the wire: nothing played until all of it had arrived, and
 * below ~190 KB/s nothing ever did (a 5 MB recording timed out four times
 * in a row on a degraded link). At 512 KiB a reply is ~700 KB, the first
 * bytes reach the player eight times sooner, and a link only has to sustain
 * ~25 KB/s for a read to land. Smaller still would spend a relay round trip
 * per few hundred KB on a healthy link.
 */
export const ARTIFACT_OBJECT_SPAN_BYTES = 512 * 1024;

/**
 * The base policy every sandbox document runs under. The sandbox loader's own
 * `<meta>` carries the same text, and a page's stricter policy is added on top
 * as another meta.
 */
export const SANDBOX_CONTENT_SECURITY_POLICY =
  "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'none'; base-uri 'none'";

/** One representation within a mount, compared by the shell across a response. */
export function sandboxArtifactRepresentationId(
  parts: readonly string[],
): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(parts))));
}

export function isSandboxArtifactRepresentationId(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    value.length === 64 &&
    /^[a-f0-9]{64}$/u.test(value)
  );
}

export interface SandboxArtifactRequest {
  readonly requestId: string;
  readonly mountId: string;
  readonly path: string;
  readonly offset: number;
  readonly length: number;
}

export interface SandboxArtifactCancel {
  readonly requestId: string;
}

/** What one bounded read of an artifact's file came to. */
export type SandboxArtifactSpan =
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly offset: number;
      readonly totalBytes: number;
      readonly mediaType: string;
      readonly representationId: string;
    }
  | {
      readonly kind: "unavailable";
      readonly reason: string;
      readonly status: 404 | 503;
    };

export type SandboxArtifactReply = SandboxArtifactSpan & {
  readonly requestId: string;
};

export interface SandboxArtifactOriginParts {
  readonly artifactId: string;
  readonly mountId: string;
}

/** Supplies bounded file spans to the shell's sandbox protocol handler. */
export interface SandboxArtifactBridge {
  /** An extra CSP scheme source, including its colon; HTTPS needs none. */
  readonly policySource: string | null;
  /**
   * Non-null in a browser tab, where a worker on a site of its own serves the
   * files. Then only a page on that site can load them, and the worker can be
   * lost while a page is open.
   */
  readonly workerServing: {
    /** The worker serving this mount was lost and is back. */
    onInterrupted(
      handler: (event: { readonly mountId: string }) => void,
    ): Disposable;
  } | null;
  artifactOrigin(parts: SandboxArtifactOriginParts): string;
  /** Settles once a page may load from the mount's address. */
  register(mountId: string, artifactId: string): Promise<void>;
  unregister(mountId: string): Promise<void>;
  onRequest(handler: (request: SandboxArtifactRequest) => void): Disposable;
  onCancel(handler: (cancel: SandboxArtifactCancel) => void): Disposable;
  respond(reply: SandboxArtifactReply): Promise<void>;
}

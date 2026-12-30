import type {
  EpicReadArtifactObjectRequest,
  EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type {
  SandboxArtifactBridge,
  SandboxArtifactOriginParts,
  SandboxArtifactReply,
  SandboxArtifactRequest,
} from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { ArtifactReadSpan } from "@/lib/sandbox/artifact-serving";
import { parseArtifactAddress } from "@/lib/sandbox/artifact-serving/artifact-address";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

/**
 * THE FILES OF A FIXTURE'S HTML ARTIFACTS AND CANVASES: held here, read as the
 * host would answer, and served to their frames by a bridge a spec asks.
 */

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

const bytesBySha = new Map<string, Uint8Array>();
/** Holds the files' text for the two reads below, by the hash of each. */
export async function storeFiles(
  files: Readonly<Record<string, string>>,
): Promise<Record<string, ArtifactObjectRef>> {
  const stored: Record<string, ArtifactObjectRef> = {};
  for (const [path, text] of Object.entries(files)) {
    const bytes = new TextEncoder().encode(text);
    const sha256 = await sha256Hex(bytes);
    bytesBySha.set(sha256, bytes);
    stored[path] = {
      sha256,
      byteLength: bytes.length,
      mediaType: "text/html",
      status: "local-only",
    };
  }
  return stored;
}

export function artifactOf(
  id: string,
  kind: "html" | "canvas",
  title: string,
  files: Record<string, ArtifactObjectRef>,
): ArtifactProjection {
  return {
    id,
    kind,
    title,
    layout: "folder",
    folderName: id,
    parentId: null,
    artifactRoomId: null,
    createdAt: 0,
    updatedAt: 0,
    status: null,
    createdManually: false,
    head: { files, capturedAt: 0 },
  };
}
/** Answers `epic.readArtifactObject`. */
export function readStoredObject(
  request: EpicReadArtifactObjectRequest,
): EpicReadArtifactObjectResponse {
  const bytes = bytesBySha.get(request.sha256);
  if (bytes === undefined) return { kind: "unavailable", reason: "missing" };
  if (request.want.kind !== "range")
    return {
      kind: "text",
      text: new TextDecoder().decode(bytes),
      mediaType: "text/html",
      networkPolicy: "https-only",
    };
  const { offset, length } = request.want;
  return {
    kind: "bytes",
    offset,
    bytesBase64: base64Of(bytes.slice(offset, offset + length)),
    totalBytes: bytes.length,
    mediaType: "text/html",
  };
}

/** Answers a frame's read of a file. */
export const readStoredSpan: ArtifactReadSpan = (sha256, offset, length) => {
  const bytes = bytesBySha.get(sha256);
  return Promise.resolve(
    bytes === undefined
      ? { unavailable: "missing" }
      : {
          bytes: bytes.slice(offset, offset + length),
          totalBytes: bytes.length,
          mediaType: "text/html",
        },
  );
};

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export interface ServedFile {
  readonly status: number;
  readonly mediaType: string;
  readonly base64: string;
}

/** Native handlers reach the page through requests; a spec reaches this by `serve`. */
export class FixtureArtifactBridge implements SandboxArtifactBridge {
  readonly workerServing = null;
  readonly policySource = null;
  private readonly handlers = new Set<
    (request: SandboxArtifactRequest) => void
  >();
  private readonly replies = new Map<
    string,
    (reply: SandboxArtifactReply) => void
  >();
  private requestCounter = 0;

  artifactOrigin({ artifactId, mountId }: SandboxArtifactOriginParts): string {
    return `https://artifact-${artifactId}--${mountId}.traycer-artifact.invalid`;
  }
  register(): Promise<void> {
    return Promise.resolve();
  }
  unregister(): Promise<void> {
    return Promise.resolve();
  }
  onRequest(handler: (request: SandboxArtifactRequest) => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }
  onCancel(): Disposable {
    return { dispose: () => undefined };
  }
  respond(reply: SandboxArtifactReply): Promise<void> {
    this.replies.get(reply.requestId)?.(reply);
    this.replies.delete(reply.requestId);
    return Promise.resolve();
  }
  /** Every file here is small enough for one span. */
  async serve(url: string): Promise<ServedFile> {
    const address = parseArtifactAddress(url);
    if (address === null)
      return { status: 404, mediaType: "text/plain", base64: "" };
    const requestId = `artifact-file-${String((this.requestCounter += 1))}`;
    const reply = await new Promise<SandboxArtifactReply>((resolve) => {
      this.replies.set(requestId, resolve);
      for (const handler of this.handlers)
        handler({
          requestId,
          mountId: address.mountId,
          path: address.path,
          offset: 0,
          length: 4 * 1024 * 1024,
        });
    });
    return reply.kind === "unavailable"
      ? { status: reply.status, mediaType: "text/plain", base64: "" }
      : {
          status: 200,
          mediaType: reply.mediaType,
          base64: base64Of(reply.bytes),
        };
  }
}

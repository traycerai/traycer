import type {
  ArtifactManifest,
  ArtifactManifestEntry,
} from "@/lib/sandbox/artifact-serving/artifact-manifest";
import {
  buildArtifactAddress,
  isArtifactPath,
  newMountId,
} from "@/lib/sandbox/artifact-serving/artifact-address";
import {
  ArtifactServer,
  type ArtifactOutsideReferenceResolver,
  type ArtifactReadSpan,
  type ArtifactServeResult,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import type { ArtifactDocumentOptions } from "@/lib/sandbox/artifact-serving/artifact-document";
import { artifactContentPolicy } from "@/lib/sandbox/mcp-csp";
import type { SandboxTheme } from "@/lib/sandbox/theme-map";
import { ARTIFACT_OBJECT_SPAN_BYTES } from "@traycer-clients/shared/platform/sandbox-artifacts";
import type { ViewerSource } from "../protocol";
import { answerFile, outsideReads, reads } from "./app";

const SCHEME = "traycer-artifact:";

export interface FileRequest {
  readonly requestId: string;
  readonly mountId: string;
  readonly path: string;
  readonly offset: number;
  readonly length: number;
}

const mounts = new Map<string, ArtifactServer>();
const requests = new Map<string, AbortController>();

function bytesOf(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1)
    bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function base64Of(bytes: Uint8Array): string {
  const step = 0x8000;
  let binary = "";
  for (let start = 0; start < bytes.length; start += step)
    binary += String.fromCharCode(...bytes.subarray(start, start + step));
  return btoa(binary);
}

const readSpan: ArtifactReadSpan = async (sha256, offset, length, signal) => {
  const reply = await reads.ask(signal, (id) => ({
    type: "read",
    id,
    sha256,
    offset,
    length,
  }));
  return "unavailable" in reply
    ? reply
    : {
        bytes: bytesOf(reply.base64),
        totalBytes: reply.totalBytes,
        mediaType: reply.mediaType,
      };
};

type StoredFile = Pick<ArtifactManifestEntry, "sha256" | "byteLength">;

export async function readWhole(file: StoredFile): Promise<Uint8Array> {
  const { signal } = new AbortController();
  const whole = new Uint8Array(file.byteLength);
  for (let offset = 0; offset < file.byteLength;) {
    const span = await readSpan(
      file.sha256,
      offset,
      Math.min(ARTIFACT_OBJECT_SPAN_BYTES, file.byteLength - offset),
      signal,
    );
    if ("unavailable" in span || span.bytes.length === 0)
      throw new Error("The file could not be read");
    whole.set(span.bytes, offset);
    offset += span.bytes.length;
  }
  return whole;
}

export async function readText(file: StoredFile): Promise<string> {
  return new TextDecoder().decode(await readWhole(file));
}

const resolveOutside: ArtifactOutsideReferenceResolver = async (
  path,
  signal,
) => {
  const reply = await outsideReads.ask(signal, (id) => ({
    type: "resolve",
    id,
    path,
  }));
  return reply === "missing" ? null : reply;
};

export async function serveFile(request: FileRequest): Promise<void> {
  const { requestId, mountId, path, offset, length } = request;
  const controller = new AbortController();
  requests.set(requestId, controller);
  let result: ArtifactServeResult;
  try {
    const server = mounts.get(mountId);
    result =
      server === undefined
        ? { kind: "unavailable", reason: "unmounted", status: 404 }
        : await server.serve({
            path,
            offset,
            length,
            signal: controller.signal,
          });
  } catch {
    result = { kind: "unavailable", reason: "read-failed", status: 503 };
  } finally {
    requests.delete(requestId);
  }
  if (controller.signal.aborted) return;
  answerFile(
    result.kind === "bytes"
      ? {
          requestId,
          kind: "bytes",
          offset: result.offset,
          totalBytes: result.totalBytes,
          mediaType: result.mediaType,
          representationId: result.representationId,
          base64: base64Of(result.bytes),
        }
      : { requestId, kind: "unavailable", status: result.status },
  );
}

export function cancelFile(requestId: string): void {
  requests.get(requestId)?.abort();
}

/** `../` included, as a path from the root of the task's artifacts. */
function treePathOf(folder: string, path: string): string {
  const segments = folder === "" ? [] : folder.split("/");
  for (const segment of path.split("/")) {
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return segments.join("/");
}

export interface Mount {
  /** `null` for a path the artifact's folder cannot address. */
  readonly address: (path: string) => string | null;
  readonly replaceManifest: (manifest: ArtifactManifest) => void;
  readonly dispose: () => void;
}

export function mountFiles(
  source: ViewerSource,
  theme: SandboxTheme,
  document: Pick<ArtifactDocumentOptions, "canvas" | "canvasLinks" | "nonce">,
): Mount {
  const { artifactId, treePath, manifest } = source;
  const mountId = newMountId();
  const server = new ArtifactServer({
    treePath,
    manifest,
    readSpan,
    resolveOutsideReference: resolveOutside,
    document: {
      ...document,
      policySource: SCHEME,
      csp: artifactContentPolicy(SCHEME),
      theme,
      shortcuts: [],
    },
  });
  mounts.set(mountId, server);
  return {
    address(path) {
      const full = treePathOf(treePath, path === "" ? "index.html" : path);
      return isArtifactPath(full)
        ? buildArtifactAddress({
            origin: `${SCHEME}//artifact-${artifactId}--${mountId}`,
            artifactId,
            mountId,
            treePath: "",
            path: full,
          })
        : null;
    },
    replaceManifest: (next) => server.replaceManifest(next),
    dispose() {
      mounts.delete(mountId);
      server.dispose();
    },
  };
}

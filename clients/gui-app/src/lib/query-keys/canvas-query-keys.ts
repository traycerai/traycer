import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { artifactReadSpanFence } from "@/lib/sandbox/artifact-serving/artifact-server";

const authorityTokens = new WeakMap<object, number>();
let lastAuthorityToken = 0;

/**
 * What `source`'s bytes are read under, where its reader is fenced (an
 * indexed task's content reader, one per requester and authority): a number
 * naming that fence for as long as it lives. A document read under one is
 * never handed out under another, though it names the same object. `null`
 * for an unfenced reader, whose bytes are its object's wherever read.
 */
export function canvasSourceAuthority(
  source: SandboxSource | null,
): number | null {
  if (source?.kind !== "artifact") return null;
  const fence = artifactReadSpanFence(source.readSpan);
  if (fence === null) return null;
  const known = authorityTokens.get(fence);
  if (known !== undefined) return known;
  lastAuthorityToken += 1;
  authorityTokens.set(fence, lastAuthorityToken);
  return lastAuthorityToken;
}

export const canvasQueryKeys = {
  source: (
    artifactId: string,
    path: string,
    hash: string | null,
    source: SandboxSource | null,
  ) =>
    [
      "canvas.source",
      artifactId,
      path,
      hash,
      // The reader only consumes this immutable object, not sibling manifest files
      // or the serving callbacks. A sibling's capture must not reload this source.
      source?.kind === "artifact"
        ? {
            artifactId: source.artifactId,
            entryPath: source.entryPath,
            object: Object.hasOwn(source.manifest.files, source.entryPath)
              ? source.manifest.files[source.entryPath]
              : null,
            authority: canvasSourceAuthority(source),
          }
        : null,
    ] as const,
};

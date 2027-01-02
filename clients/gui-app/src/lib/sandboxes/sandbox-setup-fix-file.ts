import { v4 as uuidv4 } from "uuid";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { FileAttachmentAttrs } from "@traycer/protocol/common/file-attachment";
import type { SandboxSetupBuildLogPage } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  FILE_ATTACHMENT_NODE_TYPE,
  fileAttachmentAttrsOf,
  type ComposerFileAttachmentAttrs,
} from "@/lib/composer/file-attachments";
import { bytesToBase64Async } from "@/lib/composer/image-base64";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import type {
  PutFileBlob,
  FileAttachmentUploadTarget,
} from "@/lib/composer/file-attachment-upload";
import type { ImageBytes } from "@/lib/attachments/image-bytes";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  BUILD_LOG_FILE_NAME,
  type SandboxSetupFixFile,
} from "./sandbox-setup-fix-file-schema";
export {
  BUILD_LOG_FILE_NAME,
  sandboxSetupFixFileSchema,
  type SandboxSetupFixFile,
} from "./sandbox-setup-fix-file-schema";

const maxAttachmentBytes = 64 * 1024;

function setupFixNode(
  content: JsonContent,
  nodeId: string,
): FileAttachmentAttrs | null {
  if (content.type === FILE_ATTACHMENT_NODE_TYPE) {
    const attrs = fileAttachmentAttrsOf(content.attrs);
    if (attrs?.id === nodeId && attrs.fileName === BUILD_LOG_FILE_NAME)
      return attrs;
  }
  for (const child of content.content ?? []) {
    const found = setupFixNode(child, nodeId);
    if (found !== null) return found;
  }
  return null;
}

export async function setupFixFileBytes(
  auth: AuthService,
  source: SandboxSetupFixFile,
): Promise<Uint8Array<ArrayBuffer>> {
  const cloud = auth.environmentCloud();
  const read = async (
    before: string | null,
  ): Promise<SandboxSetupBuildLogPage> => {
    const result = await auth.readSandboxSetupBuildLog(
      source.environmentId,
      source.buildId,
      before,
    );
    if (result.kind !== "ok" || !cloud.onOriginSignIn())
      throw new Error("Could not load setup.");
    return result.value;
  };
  return setupLogTail(
    { versionId: source.versionId, buildId: source.buildId },
    read,
  );
}

/** Keep a UTF-8 suffix, counting the identifying header against the same limit. */
export async function setupLogTail(
  identity:
    | { versionId: string; buildId: string }
    | { versionId: string; attemptId: string },
  read: (
    before: string | null,
  ) => Promise<{ text: string; before: string | null }>,
) {
  const header = `${JSON.stringify({ ...identity, log: "end" })}\n\n`;
  const encoder = new TextEncoder();
  const capacity = maxAttachmentBytes - encoder.encode(header).length;
  if (capacity <= 0) throw new Error("Could not load setup.");
  let before: string | null = null;
  let tail = "";
  do {
    const page = await read(before);
    tail = page.text + tail;
    const bytes = encoder.encode(tail);
    if (bytes.length >= capacity) {
      let start = bytes.length - capacity;
      while ((bytes[start] & 0xc0) === 0x80) start += 1;
      tail = new TextDecoder("utf-8", { ignoreBOM: true }).decode(
        bytes.subarray(start),
      );
      break;
    }
    before = page.before;
  } while (before !== null);
  return encoder.encode(header + tail);
}

/** A build's log, as the file a message about the build carries. */
export interface SandboxSetupFixLog {
  readonly source: SandboxSetupFixFile;
  readonly attrs: ComposerFileAttachmentAttrs;
  readonly bytes: ImageBytes;
}

export async function readSetupFixLog(
  auth: AuthService,
  environmentId: string,
  build: { readonly buildId: string; readonly versionId: string },
): Promise<SandboxSetupFixLog> {
  const cloud = auth.environmentCloud();
  const { buildId, versionId } = build;
  const source = { environmentId, buildId, versionId, nodeId: uuidv4() };
  const bytes = await setupFixFileBytes(auth, source);
  const hash = await sha256Hex(bytes);
  if (!cloud.onOriginSignIn()) throw new Error("Could not load setup.");
  return {
    source,
    attrs: {
      id: source.nodeId,
      hash,
      fileName: BUILD_LOG_FILE_NAME,
      mediaType: "text/plain",
      size: bytes.length,
      uploadState: null,
    },
    bytes,
  };
}

/** A removed chip has no delivery obligation. An existing chip must match the acknowledged bytes. */
export async function prepareSetupFixFile(input: {
  readonly source: SandboxSetupFixFile;
  readonly content: JsonContent;
  readonly auth: AuthService | null;
  readonly target: FileAttachmentUploadTarget;
  readonly put: PutFileBlob;
  readonly stillCurrent: () => boolean;
}): Promise<void> {
  const { source, content, auth, target, put, stillCurrent } = input;
  const attrs = setupFixNode(content, source.nodeId);
  if (attrs === null) return;
  if (auth === null || !stillCurrent())
    throw new Error("Could not load setup.");
  const cloud = auth.environmentCloud();
  const bytes = await setupFixFileBytes(auth, source);
  if (bytes.length !== attrs.size || (await sha256Hex(bytes)) !== attrs.hash)
    throw new Error("Could not load setup.");
  const bytesBase64 = await bytesToBase64Async(bytes);
  if (!cloud.onOriginSignIn() || !stillCurrent())
    throw new Error("Could not load setup.");
  const reply = await put({
    target,
    request: {
      kind: "file",
      fileName: attrs.fileName,
      mediaType: attrs.mediaType,
      sha256: attrs.hash,
      bytesBase64,
    },
    signal: new AbortController().signal,
  });
  if (!reply.ok || !cloud.onOriginSignIn())
    throw new Error("Could not load setup.");
}

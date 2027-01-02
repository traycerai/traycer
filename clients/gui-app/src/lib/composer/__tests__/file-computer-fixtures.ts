import { vi, type Mock } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ChatFilesSupply } from "@/hooks/composer/use-supply-message-files";
import type {
  FileAttachmentUploadClient,
  PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import { sha256Hex } from "@/lib/composer/landing-image-store";
import { supplyMessageFiles } from "@/lib/composer/message-files";
import {
  docOfFileNodes,
  fileNodeAttrs,
  UNUSED_REQUESTER,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

export interface DeviceFile {
  readonly hash: string;
  readonly fileName: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
}

/** A file with bytes of its own, so no two tests share a digest. */
export async function deviceFile(fileName: string): Promise<DeviceFile> {
  const bytes = new TextEncoder().encode(crypto.randomUUID());
  return { hash: await sha256Hex(bytes), fileName, bytes };
}

export function docOfDeviceFiles(
  files: ReadonlyArray<DeviceFile>,
): JsonContent {
  return docOfFileNodes(
    files.map((file) =>
      fileNodeAttrs({ hash: file.hash, fileName: file.fileName }),
    ),
  );
}

export interface FileComputer {
  /** Answers `drafts.findFiles` for the files it has not been given. */
  readonly client: FileAttachmentUploadClient;
  readonly put: Mock<PutFileBlob>;
  /** The files step of a chat on this computer, as its tile builds it. */
  readonly supply: ChatFilesSupply;
}

/**
 * A computer that lacks `files` until each is put to it, beside a device that
 * holds `held` of them.
 */
export function fileComputer(input: {
  readonly hostId: string;
  readonly files: ReadonlyArray<DeviceFile>;
  readonly held: ReadonlyArray<DeviceFile>;
}): FileComputer {
  const stored = new Set<string>();
  const put = vi.fn<PutFileBlob>().mockImplementation(({ request }) => {
    stored.add(request.sha256);
    return Promise.resolve({ ok: true });
  });
  const client: FileAttachmentUploadClient = {
    ...UNUSED_REQUESTER,
    requestWithOptions: vi
      .fn<FileAttachmentUploadClient["requestWithOptions"]>()
      .mockImplementation(() =>
        Promise.resolve({
          missing: input.files
            .filter(({ hash }) => !stored.has(hash))
            .map(({ hash }) => hash),
          unread: [],
        }),
      ),
  };
  return {
    client,
    put,
    supply: (content, press, hostOwner) =>
      supplyMessageFiles({
        content,
        press,
        put,
        signal: null,
        target: {
          hostId: input.hostId,
          hostOwner,
          client,
          epicId: null,
          chatId: null,
        },
        readHeld: (hash) =>
          Promise.resolve(input.held.find((file) => file.hash === hash)?.bytes),
      }),
  };
}

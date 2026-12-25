/** The files of a draft that was saved in Traycer cloud. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftWrite } from "@traycer/protocol/host";
import {
  POOL_FILE_MAX_BYTES,
  type DraftsPutBlobRequestV12,
  type DraftsPutBlobResponseV12,
} from "@traycer/protocol/host/drafts/schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { FileAttachmentUploadClient } from "@/lib/composer/file-attachment-upload";
import {
  sha256Hex,
  startDraftFileWrite,
} from "@/lib/composer/landing-image-store";
import { supplySavedDraftFiles } from "@/lib/drafts/saved-draft-files";
import { useAuthStore } from "@/stores/auth/auth-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  docOfFileNodes,
  fileNodeAttrs,
  putOnlyRequester,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

const PUT_BLOB = { "drafts.putBlob": { major: 1, minor: 2 } };
const READ_FILE = { "drafts.readFile": { major: 1, minor: 0 } };

/** Keeps a file of `size` bytes on this device and answers its digest. */
async function keepFile(size: number): Promise<string> {
  const bytes = new Uint8Array(size);
  // Each test's file is its own: what a place has is remembered by digest.
  bytes.set(new TextEncoder().encode(crypto.randomUUID()));
  const hash = await sha256Hex(bytes);
  const write = startDraftFileWrite();
  await write.put(hash, bytes);
  write.end();
  return hash;
}

function draftNaming(hash: string): DraftWrite {
  return {
    draftId: "draft-1",
    kind: "chat-composer",
    target: { epicId: "epic-1", chatId: "chat-1", blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    portable: {
      content: docOfFileNodes([fileNodeAttrs({ hash })]),
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function cloud(
  answer: (request: DraftsPutBlobRequestV12) => DraftsPutBlobResponseV12,
) {
  const requests: { method: string; sha256: string }[] = [];
  const request = async (
    method: string,
    params: DraftsPutBlobRequestV12,
  ): Promise<unknown> => {
    await Promise.resolve();
    requests.push({ method, sha256: params.sha256 });
    return answer(params);
  };
  return {
    requests,
    target: {
      hostId: POOL_HOST_ID,
      client: putOnlyRequester(
        request as FileAttachmentUploadClient["requestWithOptions"],
      ),
    },
  };
}

beforeEach(() => {
  installFreshIndexedDb();
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
});

afterEach(() => {
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  vi.restoreAllMocks();
});

describe("after a draft was saved in Traycer cloud", () => {
  it("sends its file of 16 MiB there once, without asking what is there", async () => {
    recordNegotiatedHostManifest(POOL_HOST_ID, { ...PUT_BLOB, ...READ_FILE });
    const hash = await keepFile(POOL_FILE_MAX_BYTES);
    const { requests, target } = cloud(() => ({ ok: true }));

    await supplySavedDraftFiles(draftNaming(hash), target);
    await supplySavedDraftFiles(draftNaming(hash), target);

    expect(requests).toEqual([{ method: "drafts.putBlob", sha256: hash }]);
  });

  it("sends a file again after the next save when it was not taken", async () => {
    recordNegotiatedHostManifest(POOL_HOST_ID, { ...PUT_BLOB, ...READ_FILE });
    const hash = await keepFile(64);
    const { requests, target } = cloud(() => ({
      ok: false,
      reason: "digest-mismatch",
    }));

    await supplySavedDraftFiles(draftNaming(hash), target);
    await supplySavedDraftFiles(draftNaming(hash), target);

    expect(requests).toHaveLength(2);
  });

  it("keeps a larger file on the device", async () => {
    recordNegotiatedHostManifest(POOL_HOST_ID, { ...PUT_BLOB, ...READ_FILE });
    const hash = await keepFile(POOL_FILE_MAX_BYTES + 1);
    const { requests, target } = cloud(() => ({ ok: true }));

    await supplySavedDraftFiles(draftNaming(hash), target);

    expect(requests).toEqual([]);
  });

  it.each([
    { pool: "that cannot give a file back", manifest: PUT_BLOB },
    { pool: "that has not answered yet", manifest: null },
  ])("sends nothing to a pool $pool", async ({ manifest }) => {
    if (manifest !== null) recordNegotiatedHostManifest(POOL_HOST_ID, manifest);
    const hash = await keepFile(64);
    const { requests, target } = cloud(() => ({ ok: true }));

    await supplySavedDraftFiles(draftNaming(hash), target);

    expect(requests).toEqual([]);
  });
});

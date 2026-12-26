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
import { PressLegs } from "@/hooks/use-write-press";
import {
  fileSeenTo,
  uploadMessageFile,
  type FileAttachmentUploadClient,
} from "@/lib/composer/file-attachment-upload";
import { set } from "idb-keyval";
import {
  ensureMeasuredImageSizes,
  imageHashKeys,
  imageStore,
  measuredLandingImageSize,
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

/** Keeps a file of `size` bytes on this device without measuring it in the size store. */
async function keepUnmeasuredFile(size: number): Promise<string> {
  const bytes = new Uint8Array(size);
  bytes.set(new TextEncoder().encode(crypto.randomUUID()));
  const hash = await sha256Hex(bytes);
  await set(hash, bytes, imageStore());
  await imageHashKeys();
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

  it("checks an unmeasured file's actual size before uploading to Traycer cloud", async () => {
    recordNegotiatedHostManifest(POOL_HOST_ID, { ...PUT_BLOB, ...READ_FILE });
    await ensureMeasuredImageSizes();
    const smallHash = await keepUnmeasuredFile(64);
    const largeHash = await keepUnmeasuredFile(POOL_FILE_MAX_BYTES + 1);
    expect(measuredLandingImageSize(smallHash)).toBeNull();
    expect(measuredLandingImageSize(largeHash)).toBeNull();

    const { requests, target } = cloud(() => ({ ok: true }));
    await supplySavedDraftFiles(draftNaming(smallHash), target);
    await supplySavedDraftFiles(draftNaming(largeHash), target);

    expect(requests).toEqual([{ method: "drafts.putBlob", sha256: smallHash }]);
    expect(measuredLandingImageSize(largeHash)).toBe(POOL_FILE_MAX_BYTES + 1);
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

  describe("beside the upload of a message's file", () => {
    /** Every upload in the order it went out, each open until it is answered. */
    function wire() {
      const sent: string[] = [];
      const answers: (() => void)[] = [];
      const losses: (() => void)[] = [];
      const goOut = async (to: string): Promise<{ readonly ok: true }> => {
        const answer = Promise.withResolvers<{ readonly ok: true }>();
        sent.push(to);
        answers.push(() => answer.resolve({ ok: true }));
        losses.push(() => answer.reject(new Error("connection lost")));
        return answer.promise;
      };
      return {
        sent,
        answer: (index: number) => answers[index](),
        lose: (index: number) => losses[index](),
        cloud: {
          hostId: POOL_HOST_ID,
          client: putOnlyRequester((() =>
            goOut(
              "cloud",
            )) as FileAttachmentUploadClient["requestWithOptions"]),
        },
        /** A message's file; the answer starts its upload. */
        messageFile: async (name: string) => {
          const bytes = new TextEncoder().encode(crypto.randomUUID());
          const hash = await sha256Hex(bytes);
          const { client } = cloud(() => ({ ok: true })).target;
          return () =>
            uploadMessageFile({
              file: { hash, fileName: `${name}.txt`, mediaType: "text/plain" },
              target: { hostId: "team-computer", client },
              read: () => Promise.resolve(bytes),
              put: () => goOut(name),
              press: {
                signIn: null,
                notice: { shows: () => false, hold: () => undefined },
                legs: new PressLegs(),
              },
              signal: new AbortController().signal,
              givesWay: false,
            });
        },
      };
    }

    beforeEach(() => {
      recordNegotiatedHostManifest(POOL_HOST_ID, { ...PUT_BLOB, ...READ_FILE });
    });

    it("lets the message's file go at once, and is not sent again when it was out already", async () => {
      const { sent, answer, cloud: target, messageFile } = wire();
      const upload = await messageFile("message");
      const hash = await keepFile(64);
      const saved = supplySavedDraftFiles(draftNaming(hash), target);
      await vi.waitFor(() => expect(sent).toEqual(["cloud"]));

      const message = upload();

      await vi.waitFor(() => expect(sent).toEqual(["cloud", "message"]));
      answer(1);
      expect(await message).toBe("stored");
      answer(0);
      await saved;
      expect(fileSeenTo("user-1", POOL_HOST_ID, hash)).toBe(true);
      expect(sent).toHaveLength(2);
    });

    it("is sent after the message's file when its request was lost meanwhile", async () => {
      const { sent, answer, lose, cloud: target, messageFile } = wire();
      const upload = await messageFile("message");
      const saved = supplySavedDraftFiles(
        draftNaming(await keepFile(64)),
        target,
      );
      await vi.waitFor(() => expect(sent).toEqual(["cloud"]));
      const message = upload();
      await vi.waitFor(() => expect(sent).toEqual(["cloud", "message"]));

      lose(0);
      answer(1);
      await message;

      await vi.waitFor(() =>
        expect(sent).toEqual(["cloud", "message", "cloud"]),
      );
      answer(2);
      await saved;
    });

    it("goes out after the message's file when it was still being read", async () => {
      const { sent, answer, cloud: target, messageFile } = wire();
      const upload = await messageFile("message");
      const hash = await keepFile(64);
      const read = Promise.withResolvers<undefined>();
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      const reading = vi
        .spyOn(crypto.subtle, "digest")
        .mockImplementationOnce(async (algorithm, data) => {
          await read.promise;
          return digest(algorithm, data);
        });
      const saved = supplySavedDraftFiles(draftNaming(hash), target);
      await vi.waitFor(() => expect(reading).toHaveBeenCalled());

      const message = upload();
      read.resolve(undefined);

      await vi.waitFor(() => expect(sent).toEqual(["message"]));
      answer(0);
      await message;
      await vi.waitFor(() => expect(sent).toEqual(["message", "cloud"]));
      answer(1);
      await saved;
      expect(sent).toHaveLength(2);
    });

    it("lets each message's file that comes while it waits go first", async () => {
      const { sent, answer, cloud: target, messageFile } = wire();
      const hash = await keepFile(64);
      const uploads = [
        await messageFile("first"),
        await messageFile("second"),
        await messageFile("third"),
      ];
      const messages = [uploads[0]()];
      const saved = supplySavedDraftFiles(draftNaming(hash), target);
      await vi.waitFor(() =>
        expect(fileSeenTo("user-1", POOL_HOST_ID, hash)).toBe(true),
      );
      messages.push(uploads[1](), uploads[2]());

      for (const index of [0, 1, 2, 3]) {
        await vi.waitFor(() => expect(sent).toHaveLength(index + 1));
        answer(index);
      }
      await Promise.all([...messages, saved]);

      expect(sent).toEqual(["first", "second", "third", "cloud"]);
    });
  });
});

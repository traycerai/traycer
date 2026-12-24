import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { IDBObjectStore as FakeIDBObjectStore } from "fake-indexeddb";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

import {
  attachFileAttachment,
  cancelFileAttachmentUpload,
  readFileAttachmentUploadStatus,
  refuseFileAttachment,
  resumeFileAttachmentUpload,
  showRemoteAttachRefusedToast,
  showTooManyFilesToast,
  subscribeFileAttachmentUploads,
  type FileInsertion,
  type FileNodeSettle,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import { type ComposerFileAttachmentAttrs } from "@/lib/composer/file-attachments";
import {
  getImageBytes,
  sessionHashKeys,
  sha256Hex,
  startDraftFileWrite,
} from "@/lib/composer/landing-image-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  fileNodeAttrs,
  freshHostId,
  okPut,
  oversizedFile,
  recordingSettle,
  testWritePress,
  targetFor,
  uniqueFile,
  waitForSettled,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
}));

function settled(id: string): Promise<void> {
  return waitForSettled(id, readFileAttachmentUploadStatus);
}

interface Attached {
  readonly attrs: ComposerFileAttachmentAttrs;
  readonly settle: Mock<FileNodeSettle>;
}

async function attach(input: {
  readonly file: File;
  readonly hostId: string;
  readonly put: PutFileBlob;
}): Promise<Attached> {
  const inserted: ComposerFileAttachmentAttrs[] = [];
  const settle = recordingSettle();
  const insert: FileInsertion = (attrs) => {
    inserted.push(attrs);
    return "inserted";
  };
  await attachFileAttachment({
    file: input.file,
    target: targetFor(input.hostId),
    press: testWritePress().press,
    put: input.put,
    insert,
    settle,
  });
  const attrs = inserted.at(0);
  if (attrs === undefined) throw new Error("expected the node to be inserted");
  return { attrs, settle };
}

beforeEach(() => {
  toasts.error.mockClear();
  resetNegotiatedManifests();
  installFreshIndexedDb();
});

afterEach(() => {
  resetNegotiatedManifests();
});

describe("refuseFileAttachment", () => {
  it("refuses a file over the cap, with no host consulted", () => {
    expect(refuseFileAttachment(oversizedFile(), null)).toBe("too-large");
  });

  it("refuses when the composer has no host", () => {
    expect(refuseFileAttachment(uniqueFile("a.txt"), null)).toBe("no-host");
  });

  it("refuses a host whose drafts.putBlob is below 1.2, and one without the method", () => {
    const hostId = freshHostId("host");
    const file = uniqueFile("a.txt");
    recordNegotiatedHostManifest(hostId, {
      "drafts.putBlob": { major: 1, minor: 1 },
    });
    expect(refuseFileAttachment(file, targetFor(hostId))).toBe("host-outdated");
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(hostId, {
      "drafts.getBlob": { major: 1, minor: 0 },
    });
    expect(refuseFileAttachment(file, targetFor(hostId))).toBe("host-outdated");
  });

  it("admits a 1.2 host, and a host whose handshake has not settled", () => {
    const hostId = freshHostId("host");
    const file = uniqueFile("a.txt");
    expect(refuseFileAttachment(file, targetFor(hostId))).toBeNull();
    recordNegotiatedHostManifest(hostId, {
      "drafts.putBlob": { major: 1, minor: 2 },
    });
    expect(refuseFileAttachment(file, targetFor(hostId))).toBeNull();
  });
});

describe("showTooManyFilesToast", () => {
  it("names a refused file that has no name by the placeholder", () => {
    showTooManyFilesToast([""]);
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.error.mock.calls[0][0]).toBe("Couldn't attach file.");
  });
});

describe("showRemoteAttachRefusedToast", () => {
  it.each([
    ["bot", "This bot runs on another computer. Use the attach button."],
    ["thread", "This thread runs on another computer. Use the attach button."],
    ["chat", "This agent runs on another computer. Use the attach button."],
  ] as const)(
    "names a %s in the description, and keeps the report title",
    (kind, description) => {
      toasts.error.mockClear();
      showRemoteAttachRefusedToast(["folder"], kind);
      expect(toasts.error).toHaveBeenCalledTimes(1);
      expect(toasts.error.mock.calls[0][0]).toBe("Couldn't attach folder.");
      expect(toasts.error.mock.calls[0][1]).toEqual({ description });
      expect(toasts.error.mock.calls[0][2]).toMatchObject({
        title: "Could not attach to an agent on another computer",
      });
    },
  );

  it("says nothing when nothing was refused", () => {
    toasts.error.mockClear();
    showRemoteAttachRefusedToast([], "bot");
    expect(toasts.error).not.toHaveBeenCalled();
  });
});

describe("attachFileAttachment", () => {
  it("inserts a pending node and puts the bytes as a file on the composer's host", async () => {
    const put = okPut();
    const hostId = freshHostId("host");
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });

    const { attrs, settle } = await attach({
      file,
      hostId,
      put,
    });

    expect(attrs).toMatchObject({
      hash: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      fileName: "notes.txt",
      mediaType: "text/plain",
      size: 5,
      uploadState: "pending",
    });
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");

    await settled(attrs.id);

    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("stored");
    expect(settle).toHaveBeenCalledWith(attrs.id, { kind: "stored" });
    expect(put).toHaveBeenCalledTimes(1);
    const [variables] = put.mock.calls[0];
    expect(variables.target.hostId).toBe(hostId);
    expect(variables.request).toEqual({
      kind: "file",
      sha256: attrs.hash,
      bytesBase64: btoa("hello"),
      fileName: "notes.txt",
      mediaType: "text/plain",
    });
  });

  it("falls back to a generic media type and a placeholder name", async () => {
    const { attrs } = await attach({
      file: new File([crypto.randomUUID()], "", { type: "" }),
      hostId: freshHostId("host"),
      put: okPut(),
    });
    await settled(attrs.id);
    expect(attrs.mediaType).toBe("application/octet-stream");
    expect(attrs.fileName).toBe("file");
  });

  it("puts one file on the wire at a time", async () => {
    const releases: Array<() => void> = [];
    const put = vi.fn<PutFileBlob>().mockImplementation(
      () =>
        new Promise((resolve) => {
          releases.push(() => resolve({ ok: true }));
        }),
    );
    const hostId = freshHostId("host");
    const first = await attach({
      file: uniqueFile("a.txt"),
      hostId,
      put,
    });
    const second = await attach({
      file: uniqueFile("b.txt"),
      hostId,
      put,
    });

    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(readFileAttachmentUploadStatus(second.attrs.id)).toBe("uploading");

    releases[0]();
    await settled(first.attrs.id);
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    releases[1]();
    await settled(second.attrs.id);

    expect(
      put.mock.calls.map(([variables]) => variables.request),
    ).toMatchObject([{ fileName: "a.txt" }, { fileName: "b.txt" }]);
  });

  it("removes the node and tells the person once when the upload is lost", async () => {
    const put = vi
      .fn<PutFileBlob>()
      .mockRejectedValue(new Error("socket closed"));
    const { attrs, settle } = await attach({
      file: uniqueFile("a.txt"),
      hostId: freshHostId("host"),
      put,
    });
    await settled(attrs.id);
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("failed");
    expect(settle).toHaveBeenCalledWith(attrs.id, { kind: "remove" });
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.error.mock.calls[0][0]).toBe("Couldn't attach a.txt.");
  });

  it("removes the node on a digest mismatch", async () => {
    const put = vi
      .fn<PutFileBlob>()
      .mockResolvedValue({ ok: false, reason: "digest-mismatch" });
    const { attrs, settle } = await attach({
      file: uniqueFile("a.txt"),
      hostId: freshHostId("host"),
      put,
    });
    await settled(attrs.id);
    expect(settle).toHaveBeenCalledWith(attrs.id, { kind: "remove" });
  });

  it.each([
    [
      "an unsatisfied method floor",
      new HostMethodVersionUnsatisfiedError({
        requirement: {
          method: "drafts.putBlob",
          version: { major: 1, minor: 2 },
        },
        negotiated: { major: 1, minor: 1 },
        requestId: "request-1",
        method: "drafts.putBlob",
        hostId: "host-1",
      }),
    ],
    [
      "E_HOST_UNSUPPORTED",
      new HostRpcError({
        code: "E_HOST_UNSUPPORTED",
        message: "unsupported",
        requestId: "request-1",
        method: "drafts.putBlob",
        fatalDetails: null,
      }),
    ],
  ])("asks the person to update the host on %s", async (_label, error) => {
    const put = vi.fn<PutFileBlob>().mockRejectedValue(error);
    const { attrs } = await attach({
      file: uniqueFile("a.txt"),
      hostId: freshHostId("host"),
      put,
    });
    await settled(attrs.id);
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("failed");
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.error.mock.calls[0][1]).toMatchObject({
      description: "Update this host to attach files.",
    });
  });

  it("cancelling a queued upload skips it without a toast", async () => {
    const release: Array<() => void> = [];
    const put = vi.fn<PutFileBlob>().mockImplementation(
      () =>
        new Promise((resolve) => {
          release.push(() => resolve({ ok: true }));
        }),
    );
    const hostId = freshHostId("host");
    const first = await attach({
      file: uniqueFile("a.txt"),
      hostId,
      put,
    });
    const second = await attach({
      file: uniqueFile("b.txt"),
      hostId,
      put,
    });
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));

    cancelFileAttachmentUpload(second.attrs.id);
    release[0]();
    await settled(first.attrs.id);
    const third = await attach({
      file: uniqueFile("c.txt"),
      hostId,
      put,
    });
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(2));
    release[1]();
    await settled(third.attrs.id);

    expect(readFileAttachmentUploadStatus(second.attrs.id)).toBe("cancelled");
    expect(
      put.mock.calls.map(([variables]) => variables.request),
    ).toMatchObject([{ fileName: "a.txt" }, { fileName: "c.txt" }]);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["dropped", "over-cap"] as const)(
    "uploads nothing when the insertion answers %s",
    async (answer) => {
      const put = okPut();
      const settle = recordingSettle();
      const placed = await attachFileAttachment({
        file: uniqueFile("a.txt"),
        target: targetFor(freshHostId("host")),
        press: testWritePress().press,
        put,
        insert: () => answer,
        settle,
      });
      expect(placed).toBe(answer);
      // A later upload drains the queue behind it.
      const next = await attach({
        file: uniqueFile("b.txt"),
        hostId: freshHostId("host"),
        put,
      });
      await settled(next.attrs.id);
      expect(put).toHaveBeenCalledTimes(1);
      expect(settle).not.toHaveBeenCalled();
    },
  );
});

/** Resolves with the status `id` has once it is no longer `uploading`. */
function uploadEnd(id: string): Promise<string | null> {
  return new Promise((resolve) => {
    const read = (): boolean => {
      const status = readFileAttachmentUploadStatus(id);
      if (status === "uploading") return false;
      resolve(status);
      return true;
    };
    if (read()) return;
    const unsubscribe = subscribeFileAttachmentUploads(() => {
      if (read()) unsubscribe();
    });
  });
}

/** A pending node as a restart leaves it: nothing in this renderer knows it. */
async function pendingNode(
  contents: string,
): Promise<ComposerFileAttachmentAttrs> {
  return fileNodeAttrs({
    hash: await sha256Hex(new TextEncoder().encode(contents)),
    fileName: "kept.csv",
    mediaType: "text/csv",
    size: contents.length,
    uploadState: "pending",
  });
}

async function keptNode(): Promise<ComposerFileAttachmentAttrs> {
  const contents = crypto.randomUUID();
  const attrs = await pendingNode(contents);
  const write = startDraftFileWrite();
  await write.put(attrs.hash, new TextEncoder().encode(contents));
  write.end();
  return attrs;
}

function resume(
  attrs: ComposerFileAttachmentAttrs,
  put: PutFileBlob,
  settle: FileNodeSettle,
): Promise<void> {
  return resumeFileAttachmentUpload({
    attrs,
    target: targetFor(freshHostId("host")),
    put,
    settle,
    press: testWritePress().press,
    uploadAdmission: undefined,
  });
}

/** A `put` that stays on the wire until `release`. */
function heldPut(): {
  readonly put: Mock<PutFileBlob>;
  readonly started: Promise<void>;
  readonly release: () => void;
} {
  let start: () => void = () => undefined;
  let release: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const answer = new Promise<{ ok: true }>((resolve) => {
    release = () => resolve({ ok: true });
  });
  const put = vi.fn<PutFileBlob>().mockImplementation(() => {
    start();
    return answer;
  });
  return { put, started, release: () => release() };
}

/** Resolves once every upload queued before this call has had its turn. */
async function uploadQueueDrained(): Promise<void> {
  const last = await keptNode();
  await resume(last, okPut(), recordingSettle());
  await uploadEnd(last.id);
}

describe("the device's copy of an attached file", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is written on attach, and not kept in memory", async () => {
    const { attrs } = await attach({
      file: new File(["kept bytes"], "kept.txt", { type: "text/plain" }),
      hostId: freshHostId("host"),
      put: okPut(),
    });

    expect(sessionHashKeys()).not.toContain(attrs.hash);
    expect(await getImageBytes(attrs.hash)).toEqual(
      new TextEncoder().encode("kept bytes"),
    );
  });

  it("can be refused by the store without stopping the attach or the upload", async () => {
    vi.spyOn(FakeIDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });
    const put = okPut();

    const { attrs, settle } = await attach({
      file: uniqueFile("a.txt"),
      hostId: freshHostId("host"),
      put,
    });
    expect(await uploadEnd(attrs.id)).toBe("stored");

    expect(put).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith(attrs.id, { kind: "stored" });
    expect(await getImageBytes(attrs.hash)).toBeUndefined();
  });
});

describe("resumeFileAttachmentUpload", () => {
  it("puts the device's copy and settles the node as stored", async () => {
    const attrs = await keptNode();
    const bytes = await getImageBytes(attrs.hash);
    if (bytes === undefined) throw new Error("expected the file to be kept");
    const put = okPut();
    const settle = recordingSettle();

    await resume(attrs, put, settle);
    expect(await uploadEnd(attrs.id)).toBe("stored");

    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0][0].request).toEqual({
      kind: "file",
      sha256: attrs.hash,
      bytesBase64: btoa(new TextDecoder().decode(bytes)),
      fileName: "kept.csv",
      mediaType: "text/csv",
    });
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
  });

  it("does nothing when this device does not have the file", async () => {
    const attrs = await pendingNode(crypto.randomUUID());
    const put = okPut();
    const settle = recordingSettle();

    await resume(attrs, put, settle);

    expect(readFileAttachmentUploadStatus(attrs.id)).toBeNull();
    await uploadQueueDrained();
    expect(put).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("leaves the node pending without a toast when the upload fails, to be taken up again", async () => {
    const attrs = await keptNode();
    const put = vi
      .fn<PutFileBlob>()
      .mockRejectedValueOnce(new Error("socket closed"))
      .mockResolvedValue({ ok: true });
    const settle = recordingSettle();

    await resume(attrs, put, settle);
    expect(await uploadEnd(attrs.id)).toBe("cancelled");
    expect(settle).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();

    await resume(attrs, put, settle);
    expect(await uploadEnd(attrs.id)).toBe("stored");
    expect(put).toHaveBeenCalledTimes(2);
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
  });

  it("starts one upload for a node resumed twice, and none for one already running or stored", async () => {
    const attrs = await keptNode();
    const { put, started, release } = heldPut();
    const settle = recordingSettle();

    await Promise.all([resume(attrs, put, settle), resume(attrs, put, settle)]);
    await started;
    await resume(attrs, put, settle);
    release();
    expect(await uploadEnd(attrs.id)).toBe("stored");
    await resume(attrs, put, settle);
    await uploadQueueDrained();

    expect(put).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("leaves a running upload the one that a removal abandons", async () => {
    const attrs = await keptNode();
    const { put, started, release } = heldPut();

    await resume(attrs, put, recordingSettle());
    await started;
    await resume(attrs, put, recordingSettle());
    cancelFileAttachmentUpload(attrs.id);

    expect(put.mock.calls[0][0].signal.aborted).toBe(true);
    release();
    await uploadQueueDrained();
  });

  it("puts nothing for a file removed while its upload was queued", async () => {
    const ahead = await keptNode();
    const removed = await keptNode();
    const { put, started, release } = heldPut();

    await resume(ahead, put, recordingSettle());
    await resume(removed, put, recordingSettle());
    await started;
    cancelFileAttachmentUpload(removed.id);
    release();
    await uploadQueueDrained();

    expect(put).toHaveBeenCalledTimes(1);
    expect(readFileAttachmentUploadStatus(removed.id)).toBe("cancelled");
  });
});

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import {
  IDBObjectStore as FakeIDBObjectStore,
  IDBRequest as FakeIDBRequest,
} from "fake-indexeddb";
import {
  HostMethodVersionUnsatisfiedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";

import {
  attachFileAttachment,
  cancelFileAttachmentUpload,
  readFileAttachmentUploadStatus,
  refuseFileAttachment,
  resumeFileAttachmentUpload,
  settleKeptFileAttachment,
  showRemoteAttachRefusedToast,
  showTooManyFilesToast,
  subscribeFileAttachmentUploads,
  type FileAttachmentUploadTarget,
  type FileInsertion,
  type FileNodeSettle,
  type FileUploadGate,
  type PutFileBlob,
} from "@/lib/composer/file-attachment-upload";
import {
  fakeDraftImagesMain,
  installDesktopDraftImages,
} from "@/lib/composer/__tests__/fake-draft-images-main";
import {
  type ComposerFileAttachmentAttrs,
  promptWithFileContent,
  pendingFileAttachmentIds,
} from "@/lib/composer/file-attachments";
import {
  ensureMeasuredImageSizes,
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
  UNUSED_REQUESTER,
  uploadsTo,
  waitForSettled,
} from "@/lib/composer/__tests__/file-attachment-fixtures";
import { plainHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
}));

const NO_COMPUTER = { target: null, awaitsUpload: true };

function settled(id: string): Promise<void> {
  return waitForSettled(id, readFileAttachmentUploadStatus);
}

interface Attached {
  readonly attrs: ComposerFileAttachmentAttrs;
  readonly settle: Mock<FileNodeSettle>;
}

function attach(input: {
  readonly file: File;
  readonly hostId: string;
  readonly put: PutFileBlob;
}): Promise<Attached> {
  return attachTo(targetFor(input.hostId), input.file, input.put);
}

async function attachTo(
  target: FileAttachmentUploadTarget,
  file: File,
  put: PutFileBlob,
): Promise<Attached> {
  const inserted: ComposerFileAttachmentAttrs[] = [];
  const settle = recordingSettle();
  const insert: FileInsertion = (attrs) => {
    inserted.push(attrs);
    return "inserted";
  };
  await attachFileAttachment({
    file,
    destination: { target, awaitsUpload: true },
    press: testWritePress().press,
    put,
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
    expect(refuseFileAttachment(oversizedFile(), NO_COMPUTER)).toBe(
      "too-large",
    );
  });

  it("refuses when the composer has no host", () => {
    expect(refuseFileAttachment(uniqueFile("a.txt"), NO_COMPUTER)).toBe(
      "no-host",
    );
  });

  it("refuses a host whose drafts.putBlob is below 1.2, and one without the method", () => {
    const hostId = freshHostId("host");
    const file = uniqueFile("a.txt");
    recordNegotiatedHostManifest(hostId, {
      "drafts.putBlob": { major: 1, minor: 1 },
    });
    expect(refuseFileAttachment(file, uploadsTo(hostId))).toBe("host-outdated");
    resetNegotiatedManifests();
    recordNegotiatedHostManifest(hostId, {
      "drafts.getBlob": { major: 1, minor: 0 },
    });
    expect(refuseFileAttachment(file, uploadsTo(hostId))).toBe("host-outdated");
  });

  it("admits a 1.2 host, and a host whose handshake has not settled", () => {
    const hostId = freshHostId("host");
    const file = uniqueFile("a.txt");
    expect(refuseFileAttachment(file, uploadsTo(hostId))).toBeNull();
    recordNegotiatedHostManifest(hostId, {
      "drafts.putBlob": { major: 1, minor: 2 },
    });
    expect(refuseFileAttachment(file, uploadsTo(hostId))).toBeNull();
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
  it("keeps the original upload running when its pending copy is removed from the clone", async () => {
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const prior = useAuthStore.getState();
    useAuthStore.setState({
      contextMetadata: { userId: "viewer", username: "Viewer" },
    });
    const { carryComposerDraft } =
      await import("@/lib/drafts/carry-composer-draft");
    const { useComposerDraftStore, readComposerDraftSnapshot } =
      await import("@/stores/composer/composer-draft-store");
    onTestFinished(() => {
      useComposerDraftStore.setState({ drafts: {} });
      useAuthStore.setState(prior);
    });
    const source = { epicId: "epic", chatId: "source" };
    const clone = { ...source, chatId: "clone" };
    const { put, started, release } = heldPut();
    const file = new File(["data"], "report.pdf", { type: "application/pdf" });
    const { attrs, settle } = await attach({
      file,
      hostId: freshHostId("host"),
      put,
    });
    await started;
    try {
      const content = promptWithFileContent("read this", attrs);
      useComposerDraftStore.getState().replaceDraft(source, content, null);
      carryComposerDraft(source, clone);
      const copy = readComposerDraftSnapshot(clone).content;
      const [id] = pendingFileAttachmentIds(copy);
      expect(id).toBeTruthy();
      cancelFileAttachmentUpload(id);
      expect(put.mock.calls[0][0].signal.aborted).toBe(false);
      expect(id).not.toBe(attrs.id);
      expect(copy).toEqual(
        promptWithFileContent("read this", { ...attrs, id }),
      );
      expect(readComposerDraftSnapshot(source).content).toEqual(content);
    } finally {
      release();
    }
    await settled(attrs.id);
    expect(settle).toHaveBeenCalledWith(attrs.id, { kind: "stored" });
  });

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
        destination: uploadsTo(freshHostId("host")),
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
  return resumeOn(targetFor(freshHostId("host")), attrs, put, settle);
}

function resumeOn(
  target: FileAttachmentUploadTarget,
  attrs: ComposerFileAttachmentAttrs,
  put: PutFileBlob,
  settle: FileNodeSettle,
): Promise<void> {
  return resumeFileAttachmentUpload({
    attrs,
    target,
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

    // The store takes writes in turn: the copy is in once a later one is.
    await keptNode();
    expect(sessionHashKeys()).not.toContain(attrs.hash);
    expect(await getImageBytes(attrs.hash)).toEqual(
      new TextEncoder().encode("kept bytes"),
    );
  });

  it("is not waited for by the attach or the upload", async () => {
    vi.spyOn(FakeIDBObjectStore.prototype, "get").mockImplementation(
      () => new FakeIDBRequest(),
    );
    const put = okPut();

    const { attrs } = await attach({
      file: uniqueFile("a.txt"),
      hostId: freshHostId("host"),
      put,
    });

    expect(await uploadEnd(attrs.id)).toBe("stored");
    expect(put).toHaveBeenCalledTimes(1);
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

  it("settles the node stored once an in-flight device copy finishes", async () => {
    await ensureMeasuredImageSizes();
    const main = fakeDraftImagesMain();
    const gate = Promise.withResolvers<void>();
    main.putGate = gate.promise;
    const hadRunnerHost = Object.hasOwn(globalThis, "runnerHost");
    const previousRunnerHost: unknown = Reflect.get(globalThis, "runnerHost");
    installDesktopDraftImages(main);
    const held = heldPut();
    onTestFinished(() => {
      gate.resolve();
      held.release();
      if (hadRunnerHost)
        Reflect.set(globalThis, "runnerHost", previousRunnerHost);
      else Reflect.deleteProperty(globalThis, "runnerHost");
    });

    const { attrs } = await attach({
      file: uniqueFile("slow-copy.txt"),
      hostId: freshHostId("host"),
      put: held.put,
    });
    const settle = recordingSettle();
    const settling = settleKeptFileAttachment(attrs, settle);

    expect(settle).not.toHaveBeenCalled();
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");

    gate.resolve();
    await settling;

    expect(settle).toHaveBeenCalledWith(attrs.id, { kind: "stored" });
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("stored");
  });

  it("does not settle the node when keeping the device copy fails", async () => {
    vi.spyOn(FakeIDBObjectStore.prototype, "put").mockImplementation(() => {
      throw new DOMException("no room", "QuotaExceededError");
    });
    const held = heldPut();
    onTestFinished(() => held.release());
    const { attrs } = await attach({
      file: uniqueFile("failed-copy.txt"),
      hostId: freshHostId("host"),
      put: held.put,
    });
    const settle = recordingSettle();

    await settleKeptFileAttachment(attrs, settle);

    expect(settle).not.toHaveBeenCalled();
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");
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

    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("cancelled");
    await uploadQueueDrained();
    expect(put).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  /** One computer's directory row, which the test takes on and off line. */
  function movableHost(first: "dialable" | "not-dialable") {
    const hostId = freshHostId("host");
    let row = { ...plainHostEntry(hostId), transportDialability: first };
    let changed: () => void = () => undefined;
    installHostConnectionRegistrySource({
      directory: {
        findById: (id) => (id === hostId ? row : null),
        onDirectoryChanged: (listener) => {
          changed = listener;
          return { dispose: () => undefined };
        },
      },
      leases: null,
    });
    onTestFinished(() => resetHostConnectionRegistryForTest());
    const target: FileAttachmentUploadTarget = {
      hostId,
      client: { ...UNUSED_REQUESTER, getActiveHost: () => row },
    };
    const turn = (next: "dialable" | "not-dialable"): void => {
      row = { ...row, transportDialability: next };
      changed();
    };
    return { target, turn };
  }

  /** A `put` that loses its first upload, and says when each one arrives. */
  function losingPut() {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const put = vi
      .fn<PutFileBlob>()
      .mockImplementationOnce(() => {
        first.resolve();
        return Promise.reject(new Error("socket closed"));
      })
      .mockImplementation(() => {
        second.resolve();
        return Promise.resolve({ ok: true });
      });
    return { put, first: first.promise, second: second.promise };
  }

  it("tries a failed upload again once its computer can be reached", async () => {
    const attrs = await keptNode();
    const { target, turn } = movableHost("not-dialable");
    const { put, first } = losingPut();
    const settle = recordingSettle();

    await resumeOn(target, attrs, put, settle);
    await first;
    await uploadQueueDrained();
    turn("not-dialable");
    await uploadQueueDrained();
    expect(put).toHaveBeenCalledTimes(1);
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");

    turn("dialable");
    expect(await uploadEnd(attrs.id)).toBe("stored");

    expect(put).toHaveBeenCalledTimes(2);
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
  });

  it("hands a waiting upload to the computer the draft moved to, and to no one twice", async () => {
    const attrs = await keptNode();
    const { target: before, turn } = movableHost("not-dialable");
    const after = targetFor(freshHostId("host"));
    const { put, first } = losingPut();
    const settle = recordingSettle();

    await resumeOn(before, attrs, put, settle);
    await first;
    await uploadQueueDrained();
    await resumeOn(before, attrs, put, settle);
    await uploadQueueDrained();
    expect(put).toHaveBeenCalledTimes(1);

    await resumeOn(after, attrs, put, settle);
    expect(await uploadEnd(attrs.id)).toBe("stored");
    turn("dialable");
    await uploadQueueDrained();

    expect(put.mock.calls.map(([sent]) => sent.target.hostId)).toEqual([
      before.hostId,
      after.hostId,
    ]);
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
  });

  it("waits 30 seconds before trying again on a computer that stayed reachable, without a toast", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const attrs = await keptNode();
    const { target } = movableHost("dialable");
    const { put, first, second } = losingPut();
    const settle = recordingSettle();

    await resumeOn(target, attrs, put, settle);
    await first;
    await uploadQueueDrained();
    await vi.advanceTimersByTimeAsync(29_999);
    await uploadQueueDrained();
    expect(put).toHaveBeenCalledTimes(1);
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");

    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(await uploadEnd(attrs.id)).toBe("stored");

    expect(put).toHaveBeenCalledTimes(2);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
  });

  it("leaves a node resumed after a removal to the new upload", async () => {
    const attrs = await keptNode();
    const answers = [
      Promise.withResolvers<{ ok: true }>(),
      Promise.withResolvers<{ ok: true }>(),
    ];
    const arrivals = [
      Promise.withResolvers<void>(),
      Promise.withResolvers<void>(),
    ];
    let sent = 0;
    const put = vi.fn<PutFileBlob>().mockImplementation(() => {
      const index = sent++;
      arrivals[index].resolve();
      return answers[index].promise;
    });
    const settle = recordingSettle();

    await resume(attrs, put, settle);
    await arrivals[0].promise;
    cancelFileAttachmentUpload(attrs.id);
    await resume(attrs, put, settle);
    await arrivals[1].promise;
    answers[0].resolve({ ok: true });
    await answers[0].promise;
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");

    answers[1].resolve({ ok: true });
    expect(await uploadEnd(attrs.id)).toBe("stored");

    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
  });

  it("puts nothing for a node removed while its resume was starting", async () => {
    const attrs = await keptNode();
    const put = okPut();

    const resuming = resume(attrs, put, recordingSettle());
    cancelFileAttachmentUpload(attrs.id);
    await resuming;
    await uploadQueueDrained();

    expect(put).not.toHaveBeenCalled();
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("cancelled");
  });

  it("starts one upload for a node resumed twice, and none for one already running or stored", async () => {
    const attrs = await keptNode();
    const target = targetFor(freshHostId("host"));
    const { put, started, release } = heldPut();
    const settle = recordingSettle();

    await Promise.all([
      resumeOn(target, attrs, put, settle),
      resumeOn(target, attrs, put, settle),
    ]);
    await started;
    await resumeOn(target, attrs, put, settle);
    release();
    expect(await uploadEnd(attrs.id)).toBe("stored");
    await resumeOn(target, attrs, put, settle);
    await uploadQueueDrained();

    expect(put).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("leaves a running upload the one that a removal abandons", async () => {
    const attrs = await keptNode();
    const target = targetFor(freshHostId("host"));
    const { put, started, release } = heldPut();

    await resumeOn(target, attrs, put, recordingSettle());
    await started;
    await resumeOn(target, attrs, put, recordingSettle());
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

type GateReading = "open" | "shut" | "gone";

describe("attachFileAttachment through a sandbox's gate", () => {
  /** The gate of one sandbox, moved by the test. */
  function sandboxGate(first: "open" | "shut") {
    let now: GateReading = first;
    const listeners = new Set<() => void>();
    const gate: FileUploadGate = {
      read: () => now,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const turn = (next: GateReading): void => {
      now = next;
      for (const listener of listeners) listener();
    };
    return { gate, turn };
  }

  function gatedTarget(gate: FileUploadGate): FileAttachmentUploadTarget {
    return { ...targetFor(freshHostId("sandbox")), gate };
  }

  /** Another composer's upload, over by the time this resolves. */
  async function uploadElsewhere(put: PutFileBlob): Promise<void> {
    const other = await attach({
      file: uniqueFile("other.txt"),
      hostId: freshHostId("host"),
      put,
    });
    await settled(other.attrs.id);
  }

  function putNames(put: Mock<PutFileBlob>): string[] {
    return put.mock.calls.map(([variables]) => variables.request.fileName);
  }

  it("waits for the sandbox, holding up no other upload, and goes up once when it wakes", async () => {
    const put = okPut();
    const { gate, turn } = sandboxGate("shut");
    const { attrs, settle } = await attachTo(
      gatedTarget(gate),
      uniqueFile("a.txt"),
      put,
    );

    await uploadElsewhere(put);

    expect(putNames(put)).toEqual(["other.txt"]);
    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("uploading");

    turn("open");
    await settled(attrs.id);

    expect(putNames(put)).toEqual(["other.txt", "a.txt"]);
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["still asleep", "awake again"] as const)(
    "uploads again a file whose connection was lost on the way, with the sandbox %s when the upload fails",
    async (atFailure) => {
      const losses: Array<() => void> = [];
      const put = okPut().mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            losses.push(() => reject(new Error("socket closed")));
          }),
      );
      const { gate, turn } = sandboxGate("open");
      const { attrs, settle } = await attachTo(
        gatedTarget(gate),
        uniqueFile("a.txt"),
        put,
      );
      await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));

      turn("shut");
      if (atFailure === "awake again") turn("open");
      losses[0]();
      await uploadElsewhere(put);
      turn("open");
      await settled(attrs.id);

      expect(readFileAttachmentUploadStatus(attrs.id)).toBe("stored");
      expect(putNames(put).filter((name) => name === "a.txt")).toHaveLength(2);
      expect(settle.mock.calls).toEqual([[attrs.id, { kind: "stored" }]]);
      expect(toasts.error).not.toHaveBeenCalled();
    },
  );

  it("removes a file whose upload fails while the sandbox stayed awake", async () => {
    const put = okPut().mockRejectedValueOnce(new Error("socket closed"));
    const { attrs, settle } = await attachTo(
      gatedTarget(sandboxGate("open").gate),
      uniqueFile("a.txt"),
      put,
    );

    await settled(attrs.id);

    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("failed");
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "remove" }]]);
    expect(toasts.error).toHaveBeenCalledTimes(1);
  });

  it("takes a waiting file out, and says so, when its sandbox is destroyed", async () => {
    const put = okPut();
    const { gate, turn } = sandboxGate("shut");
    const { attrs, settle } = await attachTo(
      gatedTarget(gate),
      uniqueFile("a.txt"),
      put,
    );

    turn("gone");
    await settled(attrs.id);

    expect(readFileAttachmentUploadStatus(attrs.id)).toBe("failed");
    expect(settle.mock.calls).toEqual([[attrs.id, { kind: "remove" }]]);
    expect(toasts.error).toHaveBeenCalledTimes(1);
    expect(toasts.error.mock.calls[0][0]).toBe("Couldn't attach a.txt.");
    expect(put).not.toHaveBeenCalled();
  });

  it("never uploads a file the person removed while it waited", async () => {
    const put = okPut();
    const { gate, turn } = sandboxGate("shut");
    const { attrs, settle } = await attachTo(
      gatedTarget(gate),
      uniqueFile("a.txt"),
      put,
    );

    cancelFileAttachmentUpload(attrs.id);
    turn("open");
    await uploadElsewhere(put);

    expect(putNames(put)).toEqual(["other.txt"]);
    expect(settle).not.toHaveBeenCalled();
    expect(toasts.error).not.toHaveBeenCalled();
  });
});

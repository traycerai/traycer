import type { ImageJob } from "@/lib/composer/composer-image-jobs";
import { installDraftStorageLock } from "@/lib/persist/test-support/draft-storage-lock";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import type {
  AuthContextMetadata,
  AuthProfile,
  useAuthStore as AuthStoreHook,
} from "@/stores/auth/auth-store";
import { createStubBrowserAnnotationPayloadFor } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { COMPOSER_DRAFTS_KEY } from "@traycer-clients/shared/draft-entry-operations";
import type { ImageAttachmentRewrite } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import { pngBytesWithHeader } from "@/lib/composer/__tests__/composer-image-preparation-fixtures";

const { idb, idbStringKey, idbKeyvalMock } = await vi.hoisted(
  async () => import("@/lib/composer/__tests__/fake-idb-keyval"),
);
vi.mock("idb-keyval", () => idbKeyvalMock);

const toastInfo = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { info: toastInfo, error: toastError }),
}));

const ACCT_A = "acct-a";
const ACCT_B = "acct-b";
const EMAIL_A = "a@example.test";
const EMAIL_B = "b@example.test";

const EPIC_ID = "epic-img-1";
const CHAT_ID = "chat-img-1";
const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID } as const;
const CHAT_KEY = chatDraftKey(ADDRESS);

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

let urlCounter = 0;
let originalCreateObjectURLDescriptor: PropertyDescriptor | undefined;
let originalRevokeObjectURLDescriptor: PropertyDescriptor | undefined;

function authProfile(userId: string, email: string): AuthProfile {
  return { userId, userName: userId, email };
}

function authContext(userId: string, username: string): AuthContextMetadata {
  return { userId, username };
}

function signInVerified(
  useAuthStore: typeof AuthStoreHook,
  userId: string,
  email: string,
): void {
  useAuthStore
    .getState()
    .setSignedIn(authProfile(userId, email), authContext(userId, userId), []);
}

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function docWithHashedImage(text: string, hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text },
          {
            type: "imageAttachment",
            attrs: {
              id: `img-${hash.slice(0, 8)}`,
              fileName: "pasted.png",
              b64content: null,
              hash,
              mimeType: "image/png",
              size: 12,
              byHashEligible: true,
            },
          },
        ],
      },
    ],
  };
}

function pngBytes(seed: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    seed,
    seed + 1,
    seed + 2,
    seed + 3,
  ]);
}

function makeCanvasAnnotation(
  id: string,
  comment: string,
  imageHash: string | null,
): CanvasAnnotationRecord {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: id,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Board",
    },
    capturedAt: 1_700_000_000_000,
    comment,
    counts: { elements: 0, regions: 1, strokes: 0 },
    elements: [],
    imageFileName: imageHash === null ? null : `${id}.png`,
    imageHash,
  });
}

async function installWorkingIdb() {
  const idbModule = await import("idb-keyval");
  vi.mocked(idbModule.set).mockImplementation((key, value, store) => {
    idb.dataFor(store).set(idbStringKey(key), value);
    return Promise.resolve();
  });
  vi.mocked(idbModule.get).mockImplementation((key, store) =>
    Promise.resolve(idb.dataFor(store).get(idbStringKey(key))),
  );
  vi.mocked(idbModule.del).mockImplementation((key, store) => {
    idb.dataFor(store).delete(idbStringKey(key));
    return Promise.resolve();
  });
  vi.mocked(idbModule.keys).mockImplementation((store) =>
    Promise.resolve(Array.from(idb.dataFor(store).keys())),
  );
  return idbModule;
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
}

describe("per-account task drafts: phone image GC roots and async annotation/image fences", () => {
  beforeEach(installDraftStorageLock);

  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    idb.clear();
    Reflect.deleteProperty(globalThis, "runnerHost");
    toastInfo.mockClear();
    toastError.mockClear();
    originalCreateObjectURLDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      "createObjectURL",
    );
    if (typeof URL.createObjectURL !== "function") {
      Object.defineProperty(URL, "createObjectURL", {
        configurable: true,
        writable: true,
        value: () => `blob:mock/${++urlCounter}`,
      });
    }
    vi.spyOn(URL, "createObjectURL").mockImplementation(
      () => `blob:mock/${++urlCounter}`,
    );
    originalRevokeObjectURLDescriptor = Object.getOwnPropertyDescriptor(
      URL,
      "revokeObjectURL",
    );
    if (typeof URL.revokeObjectURL !== "function") {
      Object.defineProperty(URL, "revokeObjectURL", {
        configurable: true,
        writable: true,
        value: () => undefined,
      });
    }
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    window.sessionStorage.clear();
    idb.clear();
    Reflect.deleteProperty(globalThis, "runnerHost");
    if (originalCreateObjectURLDescriptor === undefined) {
      Reflect.deleteProperty(URL, "createObjectURL");
    } else {
      Object.defineProperty(
        URL,
        "createObjectURL",
        originalCreateObjectURLDescriptor,
      );
    }
    if (originalRevokeObjectURLDescriptor === undefined) {
      Reflect.deleteProperty(URL, "revokeObjectURL");
    } else {
      Object.defineProperty(
        URL,
        "revokeObjectURL",
        originalRevokeObjectURLDescriptor,
      );
    }
    originalCreateObjectURLDescriptor = undefined;
    originalRevokeObjectURLDescriptor = undefined;
  });

  it("keeps Account A pasted images and browser/capture annotation crops in IDB across sign-out, switch to B, and cold start, while reclaiming orphans and deleted drafts", async () => {
    vi.resetModules();
    const idbModule = await installWorkingIdb();
    const [
      authMod,
      composerMod,
      newChatMod,
      imageStoreMod,
      gcMod,
      desktopDraftsMod,
    ] = await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-draft-store"),
      import("@/stores/epics/new-conversation-modal-store"),
      import("@/lib/composer/landing-image-store"),
      import("@/lib/composer/landing-image-gc"),
      import("@/lib/persist/desktop-drafts"),
    ]);
    expect(desktopDraftsMod.draftsServedByMainProcess()).toBe(false);

    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);

    const storeBlob = async (seed: number): Promise<string> => {
      const write = imageStoreMod.startImageWrite();
      try {
        return await write.put(pngBytes(seed));
      } finally {
        write.end();
      }
    };

    const composerPastedHash = await storeBlob(11);
    const composerBrowserAnnHash = await storeBlob(22);
    const newChatPastedHash = await storeBlob(33);
    const newChatCaptureAnnHash = await storeBlob(44);
    const orphanHash = "e".repeat(64);
    await idbModule.set(orphanHash, pngBytes(99), imageStoreMod.imageStore());

    // Release in-memory session cache for the four stored hashes so IDB survival
    // depends strictly on live/persisted roots, matching cold-start or second sweep.
    for (const hash of [
      composerPastedHash,
      composerBrowserAnnHash,
      newChatPastedHash,
      newChatCaptureAnnHash,
    ]) {
      imageStoreMod.releaseSession(hash);
    }

    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(
        ADDRESS,
        docWithHashedImage("A pasted composer", composerPastedHash),
        { from: 1, to: 1 },
      );
    const stubBrowser = createStubBrowserAnnotationPayloadFor({
      annotationId: "ann-browser-gc",
      tabId: "tab-gc",
      sessionId: "sess-gc",
      comment: "Browser crop for A",
    });
    composerMod.useComposerDraftStore.getState().addBrowserAnnotation(ADDRESS, {
      kind: "browser-annotation",
      ...stubBrowser.payload,
      source: {
        kind: "browser",
        tabId: stubBrowser.payload.tabId,
        sessionId: stubBrowser.payload.sessionId,
        origin: stubBrowser.payload.origin,
        pageUrl: stubBrowser.payload.pageUrl,
        pageTitle: stubBrowser.payload.pageTitle,
      },
      imageFileName: "browser-crop.png",
      imageHash: composerBrowserAnnHash,
    });

    newChatMod.useNewConversationModalStore
      .getState()
      .setContent(
        EPIC_ID,
        docWithHashedImage("A pasted new-chat", newChatPastedHash),
      );
    newChatMod.setNewConversationAnnotations(EPIC_ID, ACCT_A, [
      makeCanvasAnnotation(
        "ann-new-chat-gc",
        "Capture crop for A",
        newChatCaptureAnnHash,
      ),
    ]);

    const expectedAccountAHashes = [
      composerPastedHash,
      composerBrowserAnnHash,
      newChatPastedHash,
      newChatCaptureAnnHash,
    ];

    // 1. Sign out -> in-memory draft stores empty -> reconcile must keep all 4 A hashes and reclaim orphan.
    authMod.useAuthStore.getState().setSignedOut();
    gcMod.markLandingDraftsReady();
    await gcMod.reconcile();
    await flushMicrotasks();

    const keysAfterSignOut = await imageStoreMod.imageHashKeys();
    for (const hash of expectedAccountAHashes) {
      expect(keysAfterSignOut).toContain(hash);
    }
    expect(keysAfterSignOut).not.toContain(orphanHash);

    // 2. Switch to Account B with B's own text-only draft -> reconcile must still keep all 4 A hashes.
    signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("B text-only draft"), { from: 1, to: 1 });
    await gcMod.reconcile();
    await flushMicrotasks();

    const keysDuringB = await imageStoreMod.imageHashKeys();
    for (const hash of expectedAccountAHashes) {
      expect(keysDuringB).toContain(hash);
    }

    // 3. Cold start (fresh module graph, signed out, composer/new-chat stores NOT imported yet):
    // landing-image-gc startup microtask & reconcile must preserve all 4 A hashes in IDB.
    vi.resetModules();
    await installWorkingIdb();
    const [coldStoreMod, coldGcMod] = await Promise.all([
      import("@/lib/composer/landing-image-store"),
      import("@/lib/composer/landing-image-gc"),
    ]);
    coldGcMod.markLandingDraftsReady();
    await coldGcMod.reconcile();
    await flushMicrotasks();

    const { landingLiveImageRootHashes } =
      await import("@/lib/composer/landing-image-budget");
    const budgetRoots = landingLiveImageRootHashes();
    const keysAfterColdStart = await coldStoreMod.imageHashKeys();
    for (const hash of expectedAccountAHashes) {
      expect(keysAfterColdStart).toContain(hash);
      expect(budgetRoots.has(hash)).toBe(true);
    }

    // 4. Once Account A returns and clears its drafts, GC reclaims those hashes cleanly.
    const [returnedAuthMod, returnedComposerMod, returnedNewChatMod] =
      await Promise.all([
        import("@/stores/auth/auth-store"),
        import("@/stores/composer/composer-draft-store"),
        import("@/stores/epics/new-conversation-modal-store"),
      ]);
    signInVerified(returnedAuthMod.useAuthStore, ACCT_A, EMAIL_A);
    returnedComposerMod.useComposerDraftStore.getState().clearDraft(ADDRESS);
    returnedNewChatMod.useNewConversationModalStore
      .getState()
      .clearDraft(EPIC_ID, null);

    await coldGcMod.reconcile();
    await flushMicrotasks();

    const keysAfterDelete = await coldStoreMod.imageHashKeys();
    for (const hash of expectedAccountAHashes) {
      expect(keysAfterDelete).not.toContain(hash);
    }
  });

  it("holds phone image GC via LandingImageRootsUnreadableError when localStorage cannot be read", async () => {
    vi.resetModules();
    await installWorkingIdb();
    const [authMod, composerMod, imageStoreMod, budgetMod, gcMod] =
      await Promise.all([
        import("@/stores/auth/auth-store"),
        import("@/stores/composer/composer-draft-store"),
        import("@/lib/composer/landing-image-store"),
        import("@/lib/composer/landing-image-budget"),
        import("@/lib/composer/landing-image-gc"),
      ]);

    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
    const write = imageStoreMod.startImageWrite();
    const hashA = await write.put(pngBytes(55));
    write.end();
    imageStoreMod.releaseSession(hashA);

    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, docWithHashedImage("A unreadable check", hashA), {
        from: 1,
        to: 1,
      });

    signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);

    vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      key: string,
    ): string | null {
      if (
        this === window.localStorage &&
        key.startsWith(recordMapStorageKey(COMPOSER_DRAFTS_KEY, ACCT_A))
      ) {
        throw new Error("SecurityError: localStorage unavailable");
      }
      return null;
    });

    gcMod.markLandingDraftsReady();
    await expect(gcMod.reconcile()).rejects.toThrow(
      budgetMod.LandingImageRootsUnreadableError,
    );
    expect(await imageStoreMod.imageHashKeys()).toContain(hashA);
  });

  it("fences attachBrowserAnnotation across awaits on A->B switch and signed-out state, while same-account control attaches", async () => {
    vi.resetModules();
    const idbModule = await installWorkingIdb();
    const [authMod, composerMod, attachMod] = await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-draft-store"),
      import("@/lib/browser-view/annotation/browser-annotation-attach"),
    ]);

    const setSpy = vi.mocked(idbModule.set);
    setSpy.mockClear();

    // 1. Switch A -> B mid-await while write.put is in flight.
    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
    const idbWriteEntered = Promise.withResolvers<void>();
    const idbWriteGate = Promise.withResolvers<void>();
    setSpy.mockImplementationOnce(async (key, value, store) => {
      idbWriteEntered.resolve();
      await idbWriteGate.promise;
      idb.dataFor(store).set(idbStringKey(key), value);
    });

    const staleStub = createStubBrowserAnnotationPayloadFor({
      annotationId: "ann-a-mid-await",
      tabId: "tab-a",
      sessionId: "sess-a",
      comment: "Stale A browser annotation",
    });
    const attachPromise = attachMod.attachBrowserAnnotation({
      address: ADDRESS,
      payload: staleStub.payload,
      png: staleStub.png,
    });

    await idbWriteEntered.promise;
    signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("B clean composer"), { from: 1, to: 1 });
    idbWriteGate.resolve();

    const staleRes = await attachPromise;
    expect(staleRes).toEqual({ status: "store-failed" });
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([]);
    expect(composerMod.readStoredComposerDraftContent(ADDRESS)).toEqual(
      typed("B clean composer"),
    );

    // 2. Signed-out fail-closed: refuses without touching IDB or store.
    authMod.useAuthStore.getState().setSignedOut();
    setSpy.mockClear();
    const signedOutStub = createStubBrowserAnnotationPayloadFor({
      annotationId: "ann-signed-out-attach",
      tabId: "tab-1",
      sessionId: "sess-1",
      comment: "Should not attach signed out",
    });
    const signedOutRes = await attachMod.attachBrowserAnnotation({
      address: ADDRESS,
      payload: signedOutStub.payload,
      png: signedOutStub.png,
    });
    expect(signedOutRes).toEqual({ status: "store-failed" });
    expect(setSpy).not.toHaveBeenCalled();

    // 3. Same-account control: succeeds for Account A.
    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
    const okStub = createStubBrowserAnnotationPayloadFor({
      annotationId: "ann-a-ok",
      tabId: "tab-a",
      sessionId: "sess-a",
      comment: "Same-account A annotation",
    });
    const okRes = await attachMod.attachBrowserAnnotation({
      address: ADDRESS,
      payload: okStub.payload,
      png: okStub.png,
    });
    expect(okRes).toEqual({ status: "attached" });
    expect(
      composerMod
        .readComposerDraftSnapshot(ADDRESS)
        .browserAnnotations.map((entry) => entry.annotationId),
    ).toEqual(["ann-a-ok"]);
  });

  it("fences captureAndAttachCanvasAnnotation and attachCanvasAnnotation across awaits on A->B switch and signed-out state, while same-account control attaches", async () => {
    vi.resetModules();
    const idbModule = await installWorkingIdb();
    const [
      authMod,
      composerMod,
      canvasPersistMod,
      sendMod,
      attachMod,
      draftOwnerMod,
    ] = await Promise.all([
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-draft-store"),
      import("@/stores/composer/composer-canvas-persistence"),
      import("@/components/canvas-artifact/canvas-annotation-send"),
      import("@/components/canvas-artifact/canvas-annotation-attach"),
      import("@/lib/persist/draft-owner"),
    ]);

    // The window's screenshot is prepared before it is stored: it needs a size.
    const captureBytes = pngBytesWithHeader(10, 10, 77);
    const captureRegion = vi.fn(() =>
      Promise.resolve(captureBytes.buffer.slice(0)),
    );
    Reflect.set(globalThis, "runnerHost", {
      platform: {
        window: {
          captureRegion,
        },
      },
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      queueMicrotask(() => cb(0));
      return 1;
    });

    const setSpy = vi.mocked(idbModule.set);
    setSpy.mockClear();

    // 1. Switch A -> B mid-capture (during awaitPickerClosed) in captureAndAttachCanvasAnnotation.
    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
    const pickerGate = Promise.withResolvers<void>();
    const capturePromise = sendMod.captureAndAttachCanvasAnnotation({
      address: ADDRESS,
      record: makeCanvasAnnotation("canvas-a-capture", "Stale capture A", null),
      isOfShownPage: () => true,
      draw: () => Promise.resolve(null),
      captureRect: () => Promise.resolve({ x: 0, y: 0, width: 10, height: 10 }),
      awaitPickerClosed: () => pickerGate.promise,
    });

    signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);
    composerMod.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("B draft stays clean"), { from: 1, to: 1 });
    pickerGate.resolve();

    const captureResult = await capturePromise;
    expect(captureResult).toBeNull();
    expect(setSpy).not.toHaveBeenCalled();
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([]);
    expect(
      canvasPersistMod.readWindowCanvasAnnotations()[CHAT_KEY],
    ).toBeUndefined();

    // 2. Switch A -> B mid-write.put in attachCanvasAnnotation.
    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
    const putEntered = Promise.withResolvers<void>();
    const putGate = Promise.withResolvers<void>();
    setSpy.mockImplementationOnce(async (key, value, store) => {
      putEntered.resolve();
      await putGate.promise;
      idb.dataFor(store).set(idbStringKey(key), value);
    });
    const attachPromise = attachMod.attachCanvasAnnotation({
      address: ADDRESS,
      record: makeCanvasAnnotation("canvas-a-put", "Stale put A", null),
      picture: {
        bytes: captureBytes,
        fileName: "element.png",
        mimeType: "image/png",
        byteLength: captureBytes.byteLength,
        step: "verbatim",
      },
      signal: new AbortController().signal,
      lifetime: draftOwnerMod.captureDraftOwnerLifetime(),
    });

    await putEntered.promise;
    signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);
    putGate.resolve();

    const attachResult = await attachPromise;
    expect(attachResult).toBeNull();
    expect(
      composerMod.readComposerDraftSnapshot(ADDRESS).browserAnnotations,
    ).toEqual([]);
    expect(
      canvasPersistMod.readWindowCanvasAnnotations()[CHAT_KEY],
    ).toBeUndefined();

    // 3. Signed-out fail-closed.
    authMod.useAuthStore.getState().setSignedOut();
    setSpy.mockClear();
    const signedOutCapture = await sendMod.captureAndAttachCanvasAnnotation({
      address: ADDRESS,
      record: makeCanvasAnnotation("canvas-signed-out", "No owner", null),
      isOfShownPage: () => true,
      draw: () => Promise.resolve(null),
      captureRect: () => Promise.resolve({ x: 0, y: 0, width: 10, height: 10 }),
      awaitPickerClosed: () => Promise.resolve(),
    });
    expect(signedOutCapture).toBeNull();
    const signedOutDirect = await attachMod.attachCanvasAnnotation({
      address: ADDRESS,
      record: makeCanvasAnnotation("canvas-signed-out-2", "No owner", null),
      picture: {
        bytes: captureBytes,
        fileName: "element.png",
        mimeType: "image/png",
        byteLength: captureBytes.byteLength,
        step: "verbatim",
      },
      signal: new AbortController().signal,
      lifetime: draftOwnerMod.captureDraftOwnerLifetime(),
    });
    expect(signedOutDirect).toBeNull();
    expect(setSpy).not.toHaveBeenCalled();

    // 4. Same-account control: Account A stays signed in -> attaches to A's composer & canvas sidecar.
    signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
    const attachedA = await sendMod.captureAndAttachCanvasAnnotation({
      address: ADDRESS,
      record: makeCanvasAnnotation("canvas-a-ok", "Same-account A", null),
      isOfShownPage: () => true,
      draw: () => Promise.resolve(null),
      captureRect: () => Promise.resolve({ x: 0, y: 0, width: 10, height: 10 }),
      awaitPickerClosed: () => Promise.resolve(),
    });
    expect(attachedA).not.toBeNull();
    expect(attachedA?.annotationId).toBe("canvas-a-ok");
    expect(attachedA?.imageHash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      composerMod
        .readComposerDraftSnapshot(ADDRESS)
        .browserAnnotations.map((entry) => entry.annotationId),
    ).toEqual(["canvas-a-ok"]);
    const windowCanvas = canvasPersistMod.readWindowCanvasAnnotations();
    expect(windowCanvas[CHAT_KEY]?.map((entry) => entry.annotationId)).toEqual([
      "canvas-a-ok",
    ]);
  });

  it("drops an in-flight useComposerPendingImageIngest rewrite when Account A switches to Account B mid-await, and applies for same-account control", async () => {
    vi.resetModules();
    const idbModule = await installWorkingIdb();
    const [rtl, authMod, ingestMod] = await Promise.all([
      import("@testing-library/react"),
      import("@/stores/auth/auth-store"),
      import("@/hooks/composer/use-composer-pending-image-ingest"),
    ]);

    const { act, cleanup, renderHook } = rtl;
    const rewriteImageAttachmentHashById = vi.fn<
      (id: string, rewrite: ImageAttachmentRewrite) => boolean
    >(() => true);
    const editorRef = {
      current: {
        isReady: () => true,
        getJSON: () => typed(""),
        removeImageAttachmentById: vi.fn(),
        rewriteImageAttachmentHashById,
      },
    };
    const pendingJobs: Array<Promise<void>> = [];
    const runPendingImageJob = (job: ImageJob): void => {
      const controller = new AbortController();
      pendingJobs.push(job(controller.signal, (insert) => insert()));
    };

    try {
      signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
      const { result } = renderHook(() =>
        ingestMod.useComposerPendingImageIngest({
          editorRef,
          runPendingImageJob,
          draftId: null,
        }),
      );

      const idbEntered = Promise.withResolvers<void>();
      const idbGate = Promise.withResolvers<void>();
      vi.mocked(idbModule.set).mockImplementationOnce(
        async (key, value, store) => {
          idbEntered.resolve();
          await idbGate.promise;
          idb.dataFor(store).set(idbStringKey(key), value);
        },
      );

      let firstNodeId = "";
      act(() => {
        const outcomes = result.current.ingestPastedComposerImages([
          {
            fileName: "a-paste.png",
            mimeType: "image/png",
            b64content: PNG_BASE64,
          },
        ]);
        const first = outcomes[0];
        expect(first.kind).toBe("accepted");
        if (first.kind === "accepted") firstNodeId = first.id;
      });

      await idbEntered.promise;
      act(() => {
        signInVerified(authMod.useAuthStore, ACCT_B, EMAIL_B);
      });
      idbGate.resolve();
      await Promise.all(pendingJobs.splice(0));

      expect(rewriteImageAttachmentHashById).not.toHaveBeenCalled();

      // Same-account control: Account A stays signed in -> rewrite applies once.
      act(() => {
        signInVerified(authMod.useAuthStore, ACCT_A, EMAIL_A);
      });
      act(() => {
        const outcomes = result.current.ingestPastedComposerImages([
          {
            fileName: "a-same.png",
            mimeType: "image/png",
            b64content: PNG_BASE64,
          },
        ]);
        expect(outcomes[0]?.kind).toBe("accepted");
      });
      await Promise.all(pendingJobs.splice(0));

      expect(rewriteImageAttachmentHashById).toHaveBeenCalledTimes(1);

      // The discarded job released its node: Account A's restored draft shows
      // the node inline again in this same mount, and a second job ingests it.
      expect(firstNodeId).not.toBe("");
      act(() => {
        result.current.noteContentImages({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "imageAttachment",
                  attrs: {
                    id: firstNodeId,
                    fileName: "a-paste.png",
                    b64content: PNG_BASE64,
                    hash: null,
                    mimeType: "image/png",
                    size: 12,
                    byHashEligible: true,
                  },
                },
              ],
            },
          ],
        });
      });
      await Promise.all(pendingJobs.splice(0));

      expect(rewriteImageAttachmentHashById).toHaveBeenCalledTimes(2);
      expect(rewriteImageAttachmentHashById.mock.calls[1]?.[0]).toBe(
        firstNodeId,
      );
    } finally {
      cleanup();
    }
  });
});

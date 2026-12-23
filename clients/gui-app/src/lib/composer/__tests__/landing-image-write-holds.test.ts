/**
 * A draft image write holds its hash from the put until its caller ends it.
 * Main's real image store collects, and its poll is answered by the window's
 * real collection answer, so a hash the window forgets to root is deleted.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  DraftImagePrepare,
  DraftImagePrepareReply,
  DraftImageSettled,
} from "@traycer-clients/shared/platform/draft-images";
import type { ImageAttachmentAttrs } from "@/components/chat/composer/editor/extensions/image-attachment-extension";
import type {
  DraftDocument,
  DraftsListRequestV21,
  DraftsListResponse,
  DraftsReadBlobRequest,
  DraftsReadBlobResponse,
} from "@traycer/protocol/host";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { DRAFT_LIST_OPTIONS } from "@/lib/drafts/draft-capability";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import type { DraftImageRootPoll } from "../../../../../desktop/src/electron-main/draft-images/draft-image-store";
import {
  realDraftImagesMain,
  type RealDraftImagesMain,
} from "@/lib/composer/__tests__/real-draft-images-main";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "@/lib/persist/__tests__/desktop-draft-window";
import {
  NO_FILE_ROUTE,
  NO_MENTION_ROOTS,
  NOOP_FILE_DROPS,
  makeHandle,
} from "@/hooks/composer/__tests__/use-landing-composer-paste-test-helpers";

const HOST_ID = "restore-host";

type ResolveNamedHostClient = (
  binding: null,
  hostId: string,
) => HostClient<HostRpcRegistry> | null;

const mocks = vi.hoisted(() => ({
  resolveNamedHostClient: vi.fn<ResolveNamedHostClient>(),
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return { ...actual, getHostBindingSnapshot: () => null };
});

vi.mock("@/lib/host/binding-host-client", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/binding-host-client")>();
  return { ...actual, resolveNamedHostClient: mocks.resolveNamedHostClient };
});

let desktopMain: DesktopStateTestMain;
let images: RealDraftImagesMain;
let prepareHandler: ((prepare: DraftImagePrepare) => void) | null;
let settledHandler: ((settled: DraftImageSettled) => void) | null;
let replies: DraftImagePrepareReply[];
let passes: number;

function imageBytes(text: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(new TextEncoder().encode(text));
}

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function docWithImage(hash: string, size: number): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "imageAttachment",
            attrs: {
              id: `node-${hash}`,
              fileName: "image.png",
              hash,
              mimeType: "image/png",
              size,
            },
          },
        ],
      },
    ],
  };
}

/** Main's poll, answered by what the window's own collection answer says. */
const poll: DraftImageRootPoll = (candidates) => {
  passes += 1;
  const id = passes;
  prepareHandler?.({ id, candidates: [...candidates] });
  const reply = replies.find((answer) => answer.id === id);
  if (reply === undefined || reply.rooted === null)
    return Promise.resolve(null);
  return Promise.resolve({
    rooted: new Set(reply.rooted),
    current: () => true,
  });
};

async function storedHashes(): Promise<string[]> {
  return (await images.store.list()).images.map((image) => image.hash);
}

/** The window releases what it no longer roots, then main collects through the poll. */
async function reconcileAndCollect(): Promise<void> {
  const gc = await import("@/lib/composer/landing-image-gc");
  await gc.reconcile();
}

async function openWindow() {
  await launchDesktopDraftWindow(desktopMain, "w1", images);
  const gc = await import("@/lib/composer/landing-image-gc");
  const store = await import("@/lib/composer/landing-image-store");
  const draft = await import("@/stores/home/landing-draft-store");
  const runtime = await import("@/stores/home/draft-runtime-registry");
  await store.awaitLandingImageSizes();
  gc.markLandingDraftsReady();
  return { gc, store, draft, runtime };
}

beforeEach(async () => {
  prepareHandler = null;
  settledHandler = null;
  replies = [];
  passes = 0;
  desktopMain = await DesktopStateTestMain.create();
  images = await realDraftImagesMain(
    desktopMain.directory,
    desktopMain.service,
  );
  // The window's collection answer registers on the bridge when its module loads.
  images.bridge.onPrepare = (handler) => {
    prepareHandler = handler;
    return { dispose: () => undefined };
  };
  images.bridge.onSettled = (handler) => {
    settledHandler = handler;
    return { dispose: () => undefined };
  };
  images.bridge.answer = (reply) => {
    replies.push(reply);
  };
  images.bridge.collect = async () => {
    const outcome = await images.store.collect(poll);
    if (outcome.kind === "collected")
      settledHandler?.({ id: passes, collected: [...outcome.hashes] });
  };
  URL.createObjectURL = vi.fn(() => "blob:mock/1");
  URL.revokeObjectURL = vi.fn();
});

afterEach(async () => {
  cleanup();
  await desktopMain.close();
});

describe("a draft image write holds its hash until its caller ends it", () => {
  it("keeps a put whose reply is still in transit through a reconcile and main's poll", async () => {
    const { store } = await openWindow();
    const bytes = imageBytes("reply in transit");
    let arrive: () => void = () => undefined;
    images.heldPut = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const write = store.startImageWrite();
    const put = write.put(bytes);
    await waitFor(() => {
      expect(images.answered.puts).toBe(1);
    });

    await reconcileAndCollect();
    arrive();
    const hash = await put;

    expect(await storedHashes()).toEqual([hash]);
    write.end();
  });

  it("keeps a resolved put whose node is not inserted through a reconcile and main's poll", async () => {
    const { store } = await openWindow();
    const write = store.startImageWrite();
    const hash = await write.put(imageBytes("not inserted yet"));

    await reconcileAndCollect();

    expect(await storedHashes()).toEqual([hash]);
    expect(store.writeHeldHashKeys()).toEqual([hash]);
    write.end();
  });

  it("stops holding once the node is inserted: removing it lets the next collection take the bytes", async () => {
    const { store, draft, runtime } = await openWindow();
    const write = store.startImageWrite();
    const bytes = imageBytes("inserted then removed");
    const hash = await write.put(bytes);
    draft.useLandingDraftStore.setState({
      drafts: [
        {
          id: "live",
          content: EMPTY_DOC,
          selection: null,
          lastTouchedAt: 1,
          settings: null,
          workspace: draft.emptyLandingDraftWorkspaceSnapshot(),
          ...draft.freshLandingMirrorState(),
        },
      ],
      activeDraftId: "live",
    });
    const live = runtime.draftRuntimeRegistry.getOrHydrate("live");
    if (live === null) throw new Error("expected a live draft runtime");
    live.setSnapshot(docWithImage(hash, bytes.byteLength), null);
    write.end();

    await reconcileAndCollect();
    expect(await storedHashes()).toEqual([hash]);

    live.setSnapshot(EMPTY_DOC, null);
    await reconcileAndCollect();
    expect(await storedHashes()).toEqual([]);
  });

  it("stops holding when the caller gives the image up", async () => {
    const { store } = await openWindow();
    const write = store.startImageWrite();
    await write.put(imageBytes("abandoned"));
    write.end();

    await reconcileAndCollect();

    expect(store.writeHeldHashKeys()).toEqual([]);
    expect(await storedHashes()).toEqual([]);
  });

  it("holds nothing for a put that hashes after the write ended", async () => {
    const { store } = await openWindow();
    const write = store.startImageWrite();
    const put = write.put(imageBytes("late put"));
    write.end();
    await put;

    expect(store.writeHeldHashKeys()).toEqual([]);
  });

  it("stops holding what a failed import stored before its next put failed", async () => {
    const { store } = await openWindow();
    const { importImagesIntoLanding } =
      await import("@/lib/composer/landing-image-import");
    const first = imageBytes("first image of the import");
    const second = imageBytes("second image of the import");
    const put = images.bridge.put.bind(images.bridge);
    images.bridge.put = (hash, bytes, revision) =>
      bytes.byteLength === second.byteLength
        ? Promise.reject(new Error("main refused the put"))
        : put(hash, bytes, revision);
    const blobs = new Map([
      ["source-1", first],
      ["source-2", second],
    ]);
    const atom = (hash: string, bytes: Uint8Array): JsonContent => ({
      type: "imageAttachment",
      attrs: {
        id: `node-${hash}`,
        fileName: "image.png",
        hash,
        mimeType: "image/png",
        size: bytes.byteLength,
      },
    });
    const imported = await importImagesIntoLanding({
      draftId: "draft",
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [atom("source-1", first), atom("source-2", second)],
          },
        ],
      },
      blobHashes: [...blobs.keys()],
      readBlob: (hash) => {
        const bytes = blobs.get(hash);
        return Promise.resolve(
          bytes === undefined ? null : { bytes, mimeType: "image/png" },
        );
      },
    });
    expect(imported).toBeNull();
    expect(await storedHashes()).toHaveLength(1);

    await reconcileAndCollect();

    expect(store.writeHeldHashKeys()).toEqual([]);
    expect(await storedHashes()).toEqual([]);
  });

  it("keeps an image whose put finished while its sibling's was still in flight until both are inserted", async () => {
    const { store } = await openWindow();
    const { useLandingComposerPaste } =
      await import("@/hooks/composer/use-landing-composer-paste");
    const inserted: ImageAttachmentAttrs[][] = [];
    const { handle } = makeHandle(inserted, []);
    const editorRef = { current: handle };
    const { result } = renderHook(() =>
      useLandingComposerPaste({
        editorRef,
        draftId: null,
        disabled: false,
        fileDrops: NOOP_FILE_DROPS,
        mentionRoots: NO_MENTION_ROOTS,
        fileRoute: NO_FILE_ROUTE,
        pathsReachTarget: true,
      }),
    );
    const second = new File(["the second image"], "b.png", {
      type: "image/png",
    });
    let arrive: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const put = images.bridge.put.bind(images.bridge);
    images.bridge.put = async (hash, bytes, revision) => {
      const outcome = await put(hash, bytes, revision);
      if (bytes.byteLength === second.size) await held;
      return outcome;
    };

    act(() => {
      result.current.attachImageFiles([
        new File(["the first image"], "a.png", { type: "image/png" }),
        second,
      ]);
    });
    await waitFor(() => {
      expect(images.answered.puts).toBe(2);
    });
    // The first image's put has resolved and the second's reply is in transit.
    expect(await storedHashes()).toHaveLength(2);

    await reconcileAndCollect();
    arrive();
    await waitFor(() => {
      expect(inserted).toHaveLength(1);
    });

    const hashes = inserted[0].map((attrs) => attrs.hash);
    expect(hashes).toHaveLength(2);
    expect((await storedHashes()).sort()).toEqual([...hashes].sort());
    // Inserted, so the paste has ended its write.
    expect(store.writeHeldHashKeys()).toEqual([]);
  });
});

describe("a restored draft's images", () => {
  it("stay in main while a later image's restore is in flight, and the hold ends once the draft is installed", async () => {
    const { store } = await openWindow();
    const { prepareSavedDraft } =
      await import("@/lib/tab-recovery/saved-draft");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    const { useLandingDraftStore } =
      await import("@/stores/home/landing-draft-store");
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "owner-1", username: "owner-1" },
    });
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });

    const first = imageBytes("first restored image");
    const second = imageBytes("second restored image!");
    const hashes = [
      await store.sha256Hex(first),
      await store.sha256Hex(second),
    ];
    const bytesByHash = new Map([
      [hashes[0], first],
      [hashes[1], second],
    ]);
    const imageNode = (hash: string, bytes: Uint8Array): JsonContent => ({
      type: "imageAttachment",
      attrs: {
        id: `node-${hash}`,
        fileName: "image.png",
        hash,
        mimeType: "image/png",
        size: bytes.byteLength,
      },
    });
    const document: Extract<DraftDocument, { kind: "landing" }> = {
      draftId: "restored-draft",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 3,
      lastTouchedAt: 3,
      workspace: null,
      supersedes: null,
      ownerHostId: HOST_ID,
      origin: "own",
      adoption: { state: "adopted", hostId: HOST_ID },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                imageNode(hashes[0], first),
                imageNode(hashes[1], second),
              ],
            },
          ],
        },
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: hashes,
        closed: true,
      },
    };
    const hostEntry = { ...mockLocalHostEntry, hostId: HOST_ID };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "restore-request",
      handlers: {
        "drafts.readBlob": (
          params: DraftsReadBlobRequest,
        ): Promise<DraftsReadBlobResponse> => {
          const bytes = bytesByHash.get(params.sha256);
          if (bytes === undefined) return Promise.reject(new Error("no blob"));
          return Promise.resolve({
            ok: true,
            bytesBase64: bytesToBase64(bytes),
          });
        },
      },
    });
    messenger.setHandlerAtVersion(
      "drafts.list",
      DRAFT_LIST_OPTIONS.callerVersion,
      (_params: DraftsListRequestV21): Promise<DraftsListResponse> =>
        Promise.resolve({
          drafts: [document],
          tombstones: [],
          snapshotSeq: 3,
          scopeId: null,
        }),
    );
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      messenger,
      findHostById: (hostId) => (hostId === HOST_ID ? hostEntry : null),
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "restore-token",
      }),
    );
    mocks.resolveNamedHostClient.mockReturnValue(
      spine.createRequester(hostEntry),
    );

    // The second image's reply stays in transit after main stored it.
    let arrive: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const put = images.bridge.put.bind(images.bridge);
    images.bridge.put = async (hash, bytes, revision) => {
      const outcome = await put(hash, bytes, revision);
      if (hash === hashes[1]) await held;
      return outcome;
    };

    const restoring = prepareSavedDraft(
      { kind: "draft", draftId: "restored-draft", hostId: HOST_ID, index: 0 },
      () => true,
    );
    await waitFor(() => {
      expect(images.answered.puts).toBe(2);
    });

    await reconcileAndCollect();
    arrive();

    expect(await restoring).toBe(true);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.some((draft) => draft.id === "restored-draft"),
    ).toBe(true);
    expect((await storedHashes()).sort()).toEqual([...hashes].sort());
    expect(store.writeHeldHashKeys()).toEqual([]);
  });
});

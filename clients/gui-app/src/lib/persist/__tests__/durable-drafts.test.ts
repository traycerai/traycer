import {
  ACCOUNT_A,
  ACCOUNT_B,
  ADDRESS,
  doc,
  temporaryDirectories,
  mains,
  launchMain,
  openDraftWindow,
  openWindowFile,
} from "./durable-drafts.fixture";
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostRpcRegistry, type DraftDocument } from "@traycer/protocol/host";
import { draftsUpsertRequestSchemaV21 } from "@traycer/protocol/host/drafts/schemas";
import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  composerDocument,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";

describe("landing drafts saved by 1.5.x", () => {
  async function openLandingRenderer(
    main: DesktopStateTestMain,
    windowId: string,
  ) {
    const { windows } = await openWindowFile(main);
    await launchDesktopDraftWindow(main, windowId, null);
    const landing = await import("@/stores/home/landing-draft-store");
    const { createDesktopPerWindowProjectionBridge } =
      await import("@/lib/windows/per-window-projection-debounce");
    const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
    const projection = createDesktopPerWindowProjectionBridge({
      update: (patch) => windows.update(windowId, patch),
    });
    landing.setLandingDraftDesktopProjectionBridge(projection);
    landing.applyLandingDraftDesktopProjection(
      windows.landingProjection(windowId),
    );
    return {
      landing,
      mirror,
      projection,
      close: () => {
        projection.dispose();
        landing.setLandingDraftDesktopProjectionBridge(null);
      },
    };
  }

  it.each([
    "older live row",
    "newer live row",
    "tombstone",
    "older live row with a restart before upload",
    "older live row with an account switch before upload",
  ] as const)(
    "reconciles a saved draft with a host %s and keeps the result after restart",
    async (hostState) => {
      vi.useRealTimers();
      const main = await launchMain();
      const draftId = "7d96d320-7484-4c1f-8d17-a7580d6f774e";
      const windowId = "w0";
      const localContent = doc("typed while the host was offline");
      const lastTouchedAt = 1_796_391_533_704;
      temporaryDirectories.windows = await mkdtemp(
        join(tmpdir(), "traycer-windows-"),
      );
      await writeFile(
        join(temporaryDirectories.windows, "desktop-windows.json"),
        JSON.stringify({
          version: 2,
          ownership: [],
          windows: {
            [windowId]: {
              landingDrafts: [
                {
                  id: draftId,
                  content: localContent,
                  selection: { from: 2, to: 2 },
                  lastTouchedAt,
                  settings: null,
                  composerMode: "chat",
                  workspace: null,
                  closed: false,
                  accountFollowsDefault: true,
                },
              ],
              activeLandingDraftId: draftId,
            },
          },
        }),
      );
      let activeMain = main;
      let renderer = await openLandingRenderer(main, windowId);
      const { EMPTY_LANDING_DRAFT_CONTENT } =
        await import("@/stores/home/landing-draft-content");
      const reopens =
        hostState === "older live row with a restart before upload";
      const switchesAccount =
        hostState === "older live row with an account switch before upload";
      const keepsLocal = hostState.startsWith("older live row");
      const hostContent =
        hostState === "newer live row"
          ? doc("edited on the host later")
          : EMPTY_LANDING_DRAFT_CONTENT;
      const entry = { ...mockLocalHostEntry, hostId: "host-1" };
      let document: Extract<DraftDocument, { kind: "landing" }> = {
        draftId,
        kind: "landing",
        target: { epicId: null, chatId: null, blockId: null },
        revision: 1,
        lastTouchedAt:
          hostState === "newer live row"
            ? lastTouchedAt + 40_000
            : lastTouchedAt - 40_000,
        workspace: null,
        supersedes: null,
        ownerHostId: entry.hostId,
        origin: "own",
        adoption: { state: "adopted", hostId: entry.hostId },
        publication: {
          status: "unpublished",
          lastPublishedAt: null,
          publishedRevision: null,
          halted: null,
        },
        portable: {
          content: hostContent,
          selection: null,
          runSettings: null,
          composerMode: "chat",
          blobHashes: [],
          closed: false,
        },
      };
      const storeId = crypto.randomUUID();
      const messenger = new MockHostMessenger({
        registry: hostRpcRegistry,
        requestId: () => crypto.randomUUID(),
        handlers: {},
      });
      messenger.setHandlerAtVersion(
        "drafts.list",
        DRAFT_LIST_OPTIONS.callerVersion,
        () => ({
          storeId,
          drafts:
            hostState === "tombstone" || switchesAccount ? [] : [document],
          tombstones:
            hostState === "tombstone" ? [{ draftId, revision: 2 }] : [],
          snapshotSeq: 2,
        }),
      );
      messenger.setHandlerAtVersion(
        "drafts.upsert",
        { major: 2, minor: 1 },
        ({ draft, expectedRevision, storeId: requestedStore }) => {
          if (
            requestedStore !== storeId ||
            (draft.draftId === document.draftId &&
              expectedRevision !== document.revision)
          )
            return { outcome: "conflict", draft: document };
          if (draft.kind !== "landing")
            throw new Error("expected a landing upsert");
          document = { ...document, ...draft, revision: document.revision + 1 };
          return { draft: document };
        },
      );
      const host = new HostClient({
        registry: hostRpcRegistry,
        invalidator: createHostQueryInvalidator(new QueryClient()),
        findHostById: (id) => (id === entry.hostId ? entry : null),
        messenger,
      });
      const account = switchesAccount ? ACCOUNT_B : ACCOUNT_A;
      host.setRequestContext(
        createRequestContextFixture({
          identity: {
            userId: account,
            username: account,
            providerHandle: null,
          },
          origin: "renderer",
        }),
      );
      try {
        expect(
          renderer.landing.useLandingDraftStore.getState().drafts[0]?.content,
        ).toEqual(localContent);
        if (reopens) {
          renderer.landing.applyLandingHostDocument(document, hostContent);
          await renderer.projection.flush();
          renderer.close();
          await main.quit();
          activeMain = await launchMain();
          renderer = await openLandingRenderer(activeMain, windowId);
          expect(renderer.landing.landingDraftIsDirty(draftId)).toBe(true);
        }
        let authoredId: string | null = null;
        if (!switchesAccount) {
          const { useAuthStore } = await import("@/stores/auth/auth-store");
          useAuthStore.setState({
            status: "signed-in",
            contextMetadata: { userId: ACCOUNT_A, username: ACCOUNT_A },
          });
        }
        if (switchesAccount) {
          const { useAuthStore } = await import("@/stores/auth/auth-store");
          const { draftRuntimeRegistry } =
            await import("@/stores/home/draft-runtime-registry");
          useAuthStore.setState({
            status: "signed-in",
            contextMetadata: { userId: ACCOUNT_A, username: ACCOUNT_A },
          });
          const { landing } = renderer;
          landing.applyLandingHostDocument(document, hostContent);
          const store = landing.useLandingDraftStore.getState();
          authoredId = store.createDraft(null);
          landing.adoptLandingDraft(authoredId, entry.hostId);
          store.setDraftContent(authoredId, localContent, null);
          expect(landing.landingDraftIsDirty(draftId)).toBe(true);
          expect(landing.landingDraftIsDirty(authoredId)).toBe(true);
          draftRuntimeRegistry.teardown();
          useAuthStore.setState({
            status: "signed-in",
            contextMetadata: { userId: ACCOUNT_B, username: ACCOUNT_B },
          });
        }
        const { checkedLandingHost } =
          await import("@/lib/drafts/__tests__/checked-landing-host");
        checkedLandingHost(entry.hostId);
        const session = renderer.mirror.acquireDraftMirrorSession({
          hostId: entry.hostId,
          streamClient: fakeDraftStreamClient(),
          timing: undefined,
          client: host.createRequester(entry),
        });
        await session.refresh();
        if (authoredId !== null) {
          const listedAccounts = messenger.calls
            .filter(({ method }) => method === "drafts.list")
            .map(({ authority }) => authority.bearer.identity.userId);
          expect(new Set(listedAccounts)).toEqual(new Set([ACCOUNT_B]));
          const accountsWriting = (id: string) =>
            messenger.calls
              .filter(({ method }) => method === "drafts.upsert")
              .filter(
                ({ params }) =>
                  draftsUpsertRequestSchemaV21.parse(params).draft.draftId ===
                  id,
              )
              .map(({ authority }) => authority.bearer.identity.userId);
          expect(accountsWriting(draftId)).toEqual(accountsWriting(authoredId));
          return;
        }
        await renderer.projection.flush();
        await activeMain.quit();
        const next = await launchMain();
        const reopened = await openWindowFile(next);
        const savedDrafts = reopened.windows.get(windowId).landingDrafts;
        expect(savedDrafts).toMatchObject(
          hostState === "tombstone"
            ? []
            : [
                {
                  id: draftId,
                  content: keepsLocal ? localContent : hostContent,
                },
              ],
        );
        expect(
          messenger.calls.filter(({ method }) => method !== "drafts.list"),
        ).toMatchObject(
          keepsLocal
            ? [
                {
                  method: "drafts.upsert",
                  params: {
                    expectedRevision: 1,
                    storeId,
                    draft: {
                      draftId,
                      revision: 1,
                      lastTouchedAt,
                      portable: { content: localContent },
                    },
                  },
                },
              ]
            : [],
        );
      } finally {
        renderer.mirror.releaseDraftMirrorSession(entry.hostId);
        host.dispose();
        renderer.close();
      }
    },
  );
});

it("applies a published chat draft after renderer reload without replaying the saved row", async () => {
  vi.useRealTimers();
  const firstMain = await launchMain();
  const first = await openDraftWindow(firstMain, "w0");
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(ADDRESS, doc("saved before reload"), null);
  const firstRow =
    first.composer.useComposerDraftStore.getState().drafts[
      chatDraftKey(ADDRESS)
    ];
  if (firstRow?.draftId === null || firstRow?.draftId === undefined)
    throw new Error("expected a saved chat draft");
  first.composer.composerDraftRememberSynced(
    firstRow.draftId,
    3,
    firstRow.generation,
    { ownerHostId: OWNER_HOST_ID },
  );
  await firstMain.flush();
  await firstMain.quit();

  const reloadedMain = await launchMain();
  const reloaded = await openDraftWindow(reloadedMain, "w0");
  const reloadedRow =
    reloaded.composer.useComposerDraftStore.getState().drafts[
      chatDraftKey(ADDRESS)
    ];
  expect(reloadedRow?.draftId).toBe(firstRow.draftId);
  expect(reloadedRow?.content).toEqual(doc("saved before reload"));
  const mirror = await import("@/lib/drafts/draft-mirror-coordinator");
  const hostId = OWNER_HOST_ID;
  const entry = { ...mockLocalHostEntry, hostId };
  const hostText = doc("edited on the host after reload");
  const listedDocument = composerDocument(firstRow.draftId, 8, ADDRESS);
  if (listedDocument.kind !== "chat-composer")
    throw new Error("expected a chat-composer document");
  const hostDocument: DraftDocument = {
    ...listedDocument,
    lastTouchedAt: firstRow.lastTouchedAt + 1,
    portable: { ...listedDocument.portable, content: hostText },
  };
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  messenger.setHandlerAtVersion(
    "drafts.list",
    DRAFT_LIST_OPTIONS.callerVersion,
    () => ({ drafts: [hostDocument], tombstones: [], snapshotSeq: 8 }),
  );
  const upserts: string[] = [];
  messenger.setHandlerAtVersion(
    "drafts.upsert",
    RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
    ({ draft }) => {
      upserts.push(draft.draftId);
      return {
        draft: {
          ...hostDocument,
          ...draft,
          revision: hostDocument.revision + 1,
        },
      };
    },
  );
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (id) => (id === hostId ? entry : null),
    messenger,
  });
  host.setRequestContext(
    createRequestContextFixture({
      identity: {
        userId: ACCOUNT_A,
        username: ACCOUNT_A,
        providerHandle: null,
      },
      origin: "renderer",
    }),
  );
  mirror.bindComposerDraftHost(ADDRESS, hostId);
  const session = mirror.acquireDraftMirrorSession({
    hostId,
    streamClient: fakeDraftStreamClient(),
    timing: undefined,
    client: host.createRequester(entry),
  });
  try {
    await session.refresh();

    expect
      .soft(
        reloaded.composer.useComposerDraftStore.getState().drafts[
          chatDraftKey(ADDRESS)
        ]?.content,
      )
      .toEqual(hostText);
    expect.soft(upserts).toEqual([]);
  } finally {
    mirror.releaseDraftMirrorSession(hostId);
    mirror.unbindComposerDraftHost(ADDRESS, hostId);
    host.dispose();
  }
});

describe("landing draft folders during an import index hold", () => {
  const hostId = "host-1";
  const savedFolders = ["/last-folder", "/last-repo"];
  const folder = (path: string) => ({
    path,
    name: path.slice(1),
    repoIdentifier: null,
    hostId,
  });

  async function launchWithHeldFolders(holdFolderRead: boolean): Promise<{
    main: DesktopStateTestMain;
    recover: () => Promise<void>;
  }> {
    const earlier = await launchMain();
    await launchDesktopDraftWindow(earlier, "w0", null);
    const { useWorkspaceFoldersStore } =
      await import("@/stores/workspace/workspace-folders-store");
    const savedHost = holdFolderRead ? "other-host" : hostId;
    useWorkspaceFoldersStore.getState().addResolvedFolders(
      savedHost,
      savedFolders.map((path) => ({ ...folder(path), hostId: savedHost })),
    );
    await earlier.quit();

    let readable = false;
    let foldersReadable = !holdFolderRead;
    const main = await DesktopStateTestMain.createIn(
      temporaryDirectories.preferences,
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        readFile: (path) =>
          (!readable && path.endsWith("/import.json")) ||
          (!foldersReadable && path.endsWith("/workspace-folders.json"))
            ? Promise.reject(
                Object.assign(new Error("unreadable index"), {
                  code: "EACCES",
                }),
              )
            : nodeDesktopStateFs.readFile(path),
      },
    );
    mains.push(main);
    return {
      main,
      recover: async () => {
        readable = true;
        await main.flush();
        if (!foldersReadable) {
          foldersReadable = true;
          await main.flush();
        }
      },
    };
  }

  it.each(["sibling", "own", "sibling with late folder read"] as const)(
    "uses recovered folder memory only for an untouched draft ($0 pick)",
    async (picker) => {
      vi.useRealTimers();
      const { main, recover } = await launchWithHeldFolders(
        picker === "sibling with late folder read",
      );
      const { disk, windows } = await openWindowFile(main);
      await launchDesktopDraftWindow(main, "w2", null);
      const w2 = (await import("@/stores/workspace/workspace-folders-store"))
        .useWorkspaceFoldersStore;
      await launchDesktopDraftWindow(main, "w0", null);
      const {
        applyLandingDraftDesktopProjection,
        setLandingDraftDesktopProjectionBridge,
        useLandingDraftStore,
      } = await import("@/stores/home/landing-draft-store");
      const { useWorkspaceFoldersStore, selectWorkspaceFoldersBucket } =
        await import("@/stores/workspace/workspace-folders-store");
      const { useSelectionAuthorityStore } =
        await import("@/stores/host/selection-authority-store");
      const { onPreferenceLedgerReady, preferenceLedgerHeld } =
        await import("@/lib/persist/preference-storage");
      const { createDesktopPerWindowProjectionBridge } =
        await import("@/lib/windows/per-window-projection-debounce");
      const projection = createDesktopPerWindowProjectionBridge({
        update: (patch) => windows.update("w0", patch),
      });
      setLandingDraftDesktopProjectionBridge(projection);
      applyLandingDraftDesktopProjection(windows.landingProjection("w0"));
      useSelectionAuthorityStore.setState({
        attached: true,
        effectiveHostId: hostId,
        servingPeer: { kind: "computer", hostId: hostId },
      });
      const draft = useLandingDraftStore.getState();
      const id = draft.createDraft(null);
      draft.setDraftContent(id, doc("typed during the hold"), null);
      const rows = () => useLandingDraftStore.getState().drafts;
      const seed = () => {
        for (const row of rows()) draft.seedUnseededDraft(row.id, hostId);
      };
      // Let the draft consume every folder broadcast before the next arrives,
      // as a composer can do between Electron IPC deliveries.
      const stopFolders = useWorkspaceFoldersStore.subscribe(seed);
      const stopLedger = onPreferenceLedgerReady(seed);
      const pickedFolder = folder("/picked");
      let uneditedId = id;
      try {
        expect(preferenceLedgerHeld()).toBe(true);
        if (picker !== "own") {
          w2.getState().addResolvedFolders(hostId, [pickedFolder]);
          w2.getState().removeFolder(hostId, pickedFolder.path);
        } else {
          useWorkspaceFoldersStore
            .getState()
            .addResolvedFolders(hostId, [pickedFolder]);
          draft.addDraftResolvedFolders(id, [pickedFolder]);
          uneditedId = draft.createDraft(null);
        }
        await projection.flush();
        await recover();
        await projection.flush();
        await disk.flush();

        const defaults =
          picker === "sibling with late folder read" ? [] : savedFolders;
        const remembered =
          picker === "own" ? [...defaults, pickedFolder.path] : defaults;
        expect(
          selectWorkspaceFoldersBucket(
            useWorkspaceFoldersStore.getState(),
            hostId,
          ).folders,
        ).toEqual(remembered);
        const reopened = (await openWindowFile(main)).windows.get(
          "w0",
        ).landingDrafts;
        expect(reopened.find((row) => row.id === uneditedId)).toMatchObject({
          workspace: { folders: remembered },
        });
        expect(reopened.find((row) => row.id === id)).toMatchObject({
          content: doc("typed during the hold"),
          workspace: {
            folders: picker === "own" ? [pickedFolder.path] : remembered,
          },
        });
      } finally {
        stopLedger();
        stopFolders();
        projection.dispose();
        setLandingDraftDesktopProjectionBridge(null);
        await disk.flush();
      }
    },
  );
});

import { checkedLandingHost } from "@/lib/drafts/__tests__/checked-landing-host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  DRAFT_LIST_OPTIONS,
  RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS,
  RELEASED_DRAFT_UPSERT_OPTIONS,
} from "@/lib/drafts/draft-capability";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  landingDocument,
  CHECKED_STORE_ID,
  listDraftsOnHost,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import "fake-indexeddb/auto";
import {
  accountFactsOverride,
  resetAccountFacts,
} from "@/hooks/host/__tests__/new-task-host-seams";
import {
  accountFacts,
  sandboxOption,
} from "@/lib/composer/__tests__/new-task-host-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { createElement, Profiler } from "react";
import { act, render, renderHook } from "@testing-library/react";
import { useDraftInventory } from "@/hooks/drafts/use-draft-inventory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { DraftDocument, DraftWrite } from "@traycer/protocol/host";
import type { DraftComposerPortable } from "@traycer/protocol/persistence/draft/schemas";
import { chatRunSettingsSchemaPreUltracode } from "@traycer/protocol/persistence/epic/foundation";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  IStreamSession,
  ServerFrameHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import { setMobileApp } from "@/lib/mobile-app";
import {
  fakeDraftStreamClient,
  signallingDraftStreamClient,
} from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import {
  acquireDraftMirrorSession,
  adoptUnadoptedLandingDraftsForHost,
  applyIncomingDraftDocument,
  bindLandingAdoptionHost,
  captureDraftMirrorApplyLifetime,
  ingestCloudDraftSummary,
  resetDraftMirrorCoordinatorForTests,
  settleLandingAppliesForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { pendingIngestImageHashRoots } from "@/lib/composer/pending-ingest-image-roots";
import {
  getImageBytes,
  startImageWrite,
  releaseSession,
} from "@/lib/composer/landing-image-store";
import {
  markLandingDraftsReady,
  markLandingEditorMounted,
  reconcile,
} from "@/lib/composer/landing-image-gc";
import {
  completeLandingDraftDelete,
  landingDraftIsRetired,
  pendingLandingDraftDeleteHostId,
  pendingLandingDraftDeletesForHost,
  resetLandingDraftRetirementsForTests,
  retireLandingDraft,
} from "@/lib/drafts/landing-draft-retirement";
import {
  composerDraftRememberSynced,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  newChatDraftRememberSynced,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { notifyDraftLocalDelete } from "@/lib/drafts/draft-local-edits";
import {
  landingDraftKey,
  persistKey,
  scopedPersistKey,
  STORE_KEYS,
} from "@/lib/persist";
import {
  adoptLandingDraft,
  applyLandingDraftDesktopProjection,
  applyLandingHostDocument,
  applyLandingHostDocuments,
  collectLandingDirtyWrites,
  collectUnadoptedLandingDrafts,
  landingDraftIsDirty,
  landingDraftRememberSynced,
  resumableLandingDraftId,
  freshLandingMirrorState,
  MAX_LOCAL_ADOPTED_LANDING_MIRRORS,
  useLandingDraftStore,
  emptyLandingDraftWorkspaceSnapshot,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import {
  recordClosedHeaderTab,
  useTabRecoveryHistory,
} from "@/lib/tab-recovery/history";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import { tabSourceRefs } from "@/stores/tabs/source-refs";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { SETUP_ORIGIN } from "@/hooks/sandbox-setup/__tests__/sandbox-setup-origin-fixture";
import { landingDraftOwnSurfaceKey } from "@/stores/host/surface-host-selection-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  flattenLayoutRefs,
  findStripItemForRef,
  tabRefKey,
  type PersistedTabStripLayout,
} from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { TabRef } from "@/stores/tabs/types";
import { useHeaderTabForRef } from "@/stores/tabs/use-header-tabs";
import {
  forgetDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

const MIRROR_ACCOUNT = "landing-mirror-test-account";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(MIRROR_ACCOUNT);

const LIVE_CLAUDE_SETTINGS: ChatRunSettings = {
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
  ultracode: true,
};

const FROZEN_CLAUDE_SETTINGS = chatRunSettingsSchemaPreUltracode.parse({
  harnessId: "claude",
  model: "claude-opus-4-7",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
});

const FROZEN_CODEX_SETTINGS = chatRunSettingsSchemaPreUltracode.parse({
  harnessId: "codex",
  model: "gpt-5.5",
  permissionMode: "supervised",
  reasoningEffort: "high",
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
});

/** Typed text: a content edit dirties a draft, where a caret move does not. */
const TYPED_CONTENT = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }],
};

async function reloadWebLandingAndTabs(): Promise<void> {
  const tabKey = persistKey(STORE_KEYS.tabs);
  const storedDrafts = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  const storedTabs = window.localStorage.getItem(tabKey);
  if (storedDrafts === null || storedTabs === null)
    throw new Error("the web stores did not save their state");
  resetDraftMirrorCoordinatorForTests();
  __resetTabSyncCoordinatorForTesting();
  const ready = Promise.withResolvers<void>();
  installTabSyncCoordinator({ readyPromise: ready.promise });
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, storedDrafts);
  window.localStorage.setItem(tabKey, storedTabs);
  await useLandingDraftStore.persist.rehydrate();
  await useTabsStore.persist.rehydrate();
  ready.resolve();
  await ready.promise;
}

const SPLIT_TASK_TAB_ID = "saved-split-task";

/** A task tab to sit beside a draft in a split. */
function openSplitTaskTab(): TabRef {
  useEpicCanvasStore
    .getState()
    .openEpicTabWithId(SPLIT_TASK_TAB_ID, "saved-split-epic", "Task");
  return { kind: "epic", id: SPLIT_TASK_TAB_ID };
}

function listedWebLandingDrafts(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const document = landingDocument(
      `web-draft-${index}`,
      1,
      `Web draft ${index}`,
    );
    return {
      ...document,
      lastTouchedAt: index,
      // The oldest is open on the host; the others are closed on the host.
      portable:
        index === 0
          ? { ...document.portable, content: EMPTY_LANDING_DRAFT_CONTENT }
          : { ...document.portable, closed: true },
    };
  });
}

function listedLegacyWebLandingDrafts(count: number) {
  return listedWebLandingDrafts(count).map((document, index) => {
    if (index !== 0) return document;
    const text = landingDocument(document.draftId, 1, "Legacy saved draft");
    return {
      ...document,
      portable: { ...document.portable, content: text.portable.content },
    };
  });
}

/** Recreate an omitted text row saved by the former all-drafts projection. */
function omitLegacyListedDraft(draftId: string): void {
  const state = useLandingDraftStore.getState();
  const draft = state.drafts.find(({ id }) => id === draftId);
  if (draft === undefined || draft.adoption.state !== "adopted")
    throw new Error("expected an adopted draft from the legacy listing");
  const omittedDrafts = new Map(state.omittedDrafts);
  omittedDrafts.set(draftId, {
    id: draftId,
    adoptionHostId: draft.adoption.hostId,
    closed:
      draft.pendingView?.kind === "close-requested"
        ? "requested"
        : draft.closed,
    closedOnThisDevice: draft.closedOnThisDevice === true,
  });
  useLandingDraftStore.setState({
    drafts: state.drafts.filter(({ id }) => id !== draftId),
    omittedDrafts,
  });
}

async function recordOwnerListingWrites(
  rows: readonly Extract<DraftDocument, { kind: "landing" }>[],
  draftId: string,
): Promise<readonly DraftWrite[]> {
  const subscribed = Promise.withResolvers<void>();
  const writes: DraftWrite[] = [];
  checkedLandingHost(OWNER_HOST_ID);
  const storeId = CHECKED_STORE_ID;
  const session = acquireDraftMirrorSession({
    hostId: OWNER_HOST_ID,
    client: withDraftTestRequestMethods({
      request: (method: string, params: { readonly draft: DraftWrite }) => {
        if (method === "drafts.list")
          return Promise.resolve({
            drafts: rows,
            tombstones: [],
            storeId,
            snapshotSeq: 1,
            scopeId: null,
          });
        if (method !== "drafts.upsert" || params.draft.kind !== "landing")
          return Promise.reject(new Error(`unexpected ${method}`));
        const write = params.draft;
        writes.push(write);
        const previous = rows.find((row) => row.draftId === write.draftId);
        if (previous === undefined)
          throw new Error(`unexpected draft ${write.draftId}`);
        return Promise.resolve({
          draft: {
            ...previous,
            revision: previous.revision + 1,
            portable: {
              ...previous.portable,
              content: write.portable.content,
              closed: write.portable.closed,
            },
          },
        });
      },
    }) as never,
    streamClient: signallingDraftStreamClient(() => subscribed.resolve()),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await subscribed.promise;
  await session.flush([draftId]);
  return writes.filter((write) => write.draftId === draftId);
}

function frozenLandingHostDocument(
  draftId: string,
  revision: number,
  runSettings: DraftComposerPortable["runSettings"],
): Extract<DraftDocument, { readonly kind: "landing" }> {
  return {
    draftId,
    kind: "landing",
    target: { epicId: null, chatId: null, blockId: null },
    revision,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: "host-landing-ultracode",
    origin: "own",
    adoption: { state: "adopted", hostId: "host-landing-ultracode" },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: EMPTY_LANDING_DRAFT_CONTENT,
      selection: null,
      runSettings,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

function persistedLandingDraftIds(): string[] {
  const serialized = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (serialized === null) throw new Error("landing drafts were not persisted");
  const parsed: unknown = JSON.parse(serialized);
  if (typeof parsed !== "object" || parsed === null || !("state" in parsed))
    throw new Error("invalid persisted landing state");
  const state = parsed.state;
  if (typeof state !== "object" || state === null || !("drafts" in state))
    throw new Error("invalid persisted landing drafts");
  if (!Array.isArray(state.drafts))
    throw new Error("invalid persisted landing draft rows");
  const ids: string[] = [];
  for (const draft of state.drafts) {
    const row: unknown = draft;
    if (
      typeof row === "object" &&
      row !== null &&
      "id" in row &&
      typeof row.id === "string"
    )
      ids.push(row.id);
  }
  return ids;
}

interface ControlledStream {
  readonly client: never;
  readonly started: { value: boolean };
  readonly emit: (frame: Parameters<ServerFrameHandler>[0]) => void;
}

function controlledStream(): ControlledStream {
  const started = { value: false };
  let onFrame: ServerFrameHandler | null = null;
  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: (handler: ServerFrameHandler) => {
      onFrame = handler;
    },
    onStatusChange: () => undefined,
    hasSentOpenRequest: () => false,
    requestReconnect: () => undefined,
    close: () => undefined,
    getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
  };
  return {
    client: {
      subscribeAtVersion: () => {
        started.value = true;
        return session;
      },
    } as never,
    started,
    emit: (frame) => {
      onFrame?.(frame, null);
    },
  };
}

describe("landing draft host-mirror bookkeeping", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: MIRROR_ACCOUNT, userName: MIRROR_ACCOUNT, email: "" },
      contextMetadata: { userId: MIRROR_ACCOUNT, username: MIRROR_ACCOUNT },
    });
    installFreshIndexedDb();
    useLandingDraftStore.setState({
      drafts: [],
      activeDraftId: null,
      omittedDrafts: new Map(),
      resumeDraftId: null,
    });
    useTabRecoveryHistory.setState({ entries: [], ready: true });
    resetLandingDraftRetirementsForTests();
    resetDraftMirrorCoordinatorForTests();
  });

  afterEach(() => {
    forgetDraftComputers();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    window.localStorage.clear();
    useLandingDraftStore.setState({
      drafts: [],
      activeDraftId: null,
      omittedDrafts: new Map(),
      resumeDraftId: null,
    });
    useStagedSandboxStore.setState({ bySurface: {} });
    useTabRecoveryHistory.setState({ entries: [], ready: true });
    resetLandingDraftRetirementsForTests();
    resetDraftMirrorCoordinatorForTests();
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      profile: null,
    });
  });

  it("keeps same-line Claude intent across a frozen settings echo", async () => {
    const hostId = "host-landing-ultracode";
    const draftId = useLandingDraftStore.getState().createDraft(null);
    adoptLandingDraft(draftId, hostId);
    useLandingDraftStore
      .getState()
      .setDraftSettings(draftId, LIVE_CLAUDE_SETTINGS);

    const storeId = checkedLandingHost(hostId);
    let listed: DraftDocument[] = [];
    const subscribed = Promise.withResolvers<void>();
    const session = acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.list") {
            return Promise.resolve({
              drafts: listed,
              tombstones: [],
              storeId,
              snapshotSeq: 0,
              scopeId: null,
            });
          }
          if (method === "drafts.upsert") {
            const write = (params as { readonly draft: DraftWrite }).draft;
            return Promise.resolve({
              draft: frozenLandingHostDocument(
                write.draftId,
                write.revision + 1,
                FROZEN_CLAUDE_SETTINGS,
              ),
            });
          }
          return Promise.reject(new Error(`unexpected ${method}`));
        },
      }) as never,
      streamClient: signallingDraftStreamClient(() => subscribed.resolve()),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await subscribed.promise;
    await session.flush([draftId]);

    const findDraft = (id: string) =>
      useLandingDraftStore.getState().drafts.find((draft) => draft.id === id);
    const settingsOf = (id: string) => findDraft(id)?.settings ?? null;
    expect(findDraft(draftId)?.generation).toBe(
      findDraft(draftId)?.syncedGeneration,
    );
    expect(
      applyLandingHostDocument(
        frozenLandingHostDocument(draftId, 8, FROZEN_CLAUDE_SETTINGS),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    expect(settingsOf(draftId)).toMatchObject({
      harnessId: "claude",
      ultracode: true,
    });

    expect(
      applyLandingHostDocument(
        frozenLandingHostDocument(draftId, 9, FROZEN_CODEX_SETTINGS),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    expect(settingsOf(draftId)).toMatchObject({
      harnessId: "codex",
      ultracode: false,
    });

    expect(
      applyLandingHostDocument(
        frozenLandingHostDocument(draftId, 10, FROZEN_CLAUDE_SETTINGS),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    expect(settingsOf(draftId)).toMatchObject({
      harnessId: "claude",
      ultracode: false,
    });

    listed = [frozenLandingHostDocument(draftId, 11, null)];
    await session.refresh();
    expect(findDraft(draftId)?.hostRevision).toBe(11);
    expect(settingsOf(draftId)).toBeNull();

    useLandingDraftStore
      .getState()
      .setDraftSettings(draftId, LIVE_CLAUDE_SETTINGS);
    await session.flush([draftId]);
    expect(settingsOf(draftId)).toMatchObject({ ultracode: true });

    const nextDraftId = "landing-after-frozen-echo";
    expect(
      applyLandingHostDocument(
        frozenLandingHostDocument(nextDraftId, 1, FROZEN_CLAUDE_SETTINGS),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    expect(settingsOf(nextDraftId)).toMatchObject({ ultracode: false });
  });

  it("lands a burst of host documents in a bounded number of commits, however many arrive", async () => {
    // A launch ingests one draft per host answer. Every row of the strip reads
    // this store, so the commits it causes must not grow with the burst.
    function Drafts(): null {
      useLandingDraftStore((state) => state.drafts);
      return null;
    }
    async function commitsForBurst(count: number): Promise<number> {
      let commits = 0;
      const view = render(
        createElement(
          Profiler,
          {
            id: "drafts",
            onRender: () => {
              commits += 1;
            },
          },
          createElement(Drafts),
        ),
      );
      commits = 0;
      await act(async () => {
        await Promise.all(
          Array.from({ length: count }, (_, index) =>
            // Each from its own task, as each host answer is.
            new Promise<void>((resolve) => {
              setTimeout(resolve, 0);
            }).then(() =>
              applyIncomingDraftDocument(
                frozenLandingHostDocument(
                  `burst-${String(count)}-${String(index)}`,
                  1,
                  FROZEN_CLAUDE_SETTINGS,
                ),
              ),
            ),
          ),
        );
      });
      view.unmount();
      return commits;
    }

    expect(await commitsForBurst(20)).toBe(await commitsForBurst(2));
  });

  it("lands a host's listing in a bounded number of commits, though it applies its rows one after another", async () => {
    // The bootstrap applies each listed row only once the row before it has
    // been applied, so a row that waited out the landing window for its own
    // install would hold back every row after it, a window each.
    function Drafts(): null {
      useLandingDraftStore((state) => state.drafts);
      return null;
    }
    async function commitsForListing(count: number): Promise<number> {
      const hostId = `host-listing-${String(count)}`;
      const drafts = Array.from({ length: count }, (_, index) => ({
        ...frozenLandingHostDocument(
          `listed-${String(count)}-${String(index)}`,
          1,
          FROZEN_CLAUDE_SETTINGS,
        ),
        ownerHostId: hostId,
        adoption: { state: "adopted" as const, hostId },
      }));
      let commits = 0;
      const view = render(
        createElement(
          Profiler,
          {
            id: "drafts",
            onRender: () => {
              commits += 1;
            },
          },
          createElement(Drafts),
        ),
      );
      commits = 0;
      await act(async () => {
        acquireDraftMirrorSession({
          hostId,
          client: withDraftTestRequestMethods({
            request: (method: string) =>
              method === "drafts.list"
                ? Promise.resolve({
                    drafts,
                    tombstones: [],
                    snapshotSeq: 0,
                    scopeId: null,
                  })
                : Promise.reject(new Error(`unexpected ${method}`)),
          }) as never,
          streamClient: fakeDraftStreamClient(),
          timing: undefined,
        });
        await vi.waitFor(() => {
          expect(
            useLandingDraftStore
              .getState()
              .drafts.filter((draft) => draft.ownerHostId === hostId),
          ).toHaveLength(count);
        });
      });
      view.unmount();
      return commits;
    }

    expect(await commitsForListing(20)).toBe(await commitsForListing(2));
  });

  it("drops a row's account provenance when a listing brings another writer's newer revision", async () => {
    // The install keeps the provenance only for an echo of the revision the
    // row holds. Acknowledged ahead of its install, a newer revision would
    // already be the held one, and the install would take it for an echo.
    const hostId = "host-landing-provenance";
    const draftId = "draft-landing-provenance";
    const held = {
      ...frozenLandingHostDocument(draftId, 5, FROZEN_CLAUDE_SETTINGS),
      ownerHostId: hostId,
      adoption: { state: "adopted" as const, hostId },
    };
    expect(applyLandingHostDocument(held, EMPTY_LANDING_DRAFT_CONTENT)).toBe(
      true,
    );
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === draftId
          ? { ...draft, accountFollowsDefault: true }
          : draft,
      ),
    }));
    const rowOf = () =>
      useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === draftId);

    acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string) =>
          method === "drafts.list"
            ? Promise.resolve({
                drafts: [{ ...held, revision: 7 }],
                tombstones: [],
                snapshotSeq: 0,
                scopeId: null,
              })
            : Promise.reject(new Error(`unexpected ${method}`)),
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(rowOf()?.hostRevision).toBe(7);
    });
    await settleLandingAppliesForTests();

    expect(rowOf()?.accountFollowsDefault).toBe(false);
  });

  it("re-renders no reader when a listing re-acknowledges a row at the revision it holds", () => {
    // A listing acknowledges every row it applies, and a re-list after a
    // reconnect names rows this device already holds at those revisions.
    const draftId = "draft-reacknowledged";
    expect(
      applyLandingHostDocument(
        frozenLandingHostDocument(draftId, 3, FROZEN_CLAUDE_SETTINGS),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    const notified = vi.fn();
    const unsubscribe = useLandingDraftStore.subscribe(notified);
    landingDraftRememberSynced(draftId, 3, Number.POSITIVE_INFINITY, {
      ownerHostId: "host-landing-ultracode",
    });
    unsubscribe();

    expect(notified).not.toHaveBeenCalled();
  });

  it("keeps a host document's images held until its row is installed", async () => {
    // The hold is what keeps a local hit's bytes from a sweep until the
    // document that names them roots them. Released before the install - the
    // install waits for the landing window - a sweep in between takes bytes
    // the row then names.
    const hostId = "host-hold-through-install";
    const draftId = "draft-hold-through-install";
    const imageWrite = startImageWrite();
    const localHash = await imageWrite.put(new Uint8Array(4).fill(5));
    imageWrite.end();
    // Not session-cached: that entry is a root of its own.
    releaseSession(localHash);
    const stream = controlledStream();
    acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string) =>
          method === "drafts.list"
            ? Promise.resolve({
                drafts: [],
                tombstones: [],
                snapshotSeq: 0,
                scopeId: null,
              })
            : Promise.reject(new Error(`unexpected ${method}`)),
      }) as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const heldAtInstall: boolean[] = [];
    const unsubscribe = useLandingDraftStore.subscribe((state) => {
      if (state.drafts.some((draft) => draft.id === draftId)) {
        heldAtInstall.push(pendingIngestImageHashRoots().includes(localHash));
      }
    });
    const document = frozenLandingHostDocument(draftId, 1, null);
    await applyIncomingDraftDocument({
      ...document,
      ownerHostId: hostId,
      adoption: { state: "adopted", hostId },
      portable: { ...document.portable, blobHashes: [localHash] },
    });
    unsubscribe();

    expect(heldAtInstall[0]).toBe(true);
  });

  it("createDraft starts unadopted so typing never requires a host", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    const draft = useLandingDraftStore
      .getState()
      .drafts.find((d) => d.id === id);
    expect(draft?.adoption).toEqual({ state: "unadopted" });
    expect(collectLandingDirtyWrites("host-a")).toEqual([]);
    useLandingDraftStore
      .getState()
      .setDraftContent(id, TYPED_CONTENT, { from: 1, to: 2 });
    expect(collectUnadoptedLandingDrafts().map((d) => d.id)).toEqual([id]);
  });

  it("never offers a draft opened for one host to the mirror, and keeps its host through a host document", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === id ? { ...draft, namedHostId: "host-a" } : draft,
      ),
    }));
    useLandingDraftStore
      .getState()
      .setDraftContent(id, TYPED_CONTENT, { from: 1, to: 2 });
    expect(collectUnadoptedLandingDrafts()).toEqual([]);
    expect(
      applyLandingHostDocument(
        frozenLandingHostDocument(id, 1, FROZEN_CLAUDE_SETTINGS),
        EMPTY_LANDING_DRAFT_CONTENT,
      ),
    ).toBe(true);
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)
        ?.namedHostId,
    ).toBe("host-a");
  });

  describe("a draft holding setup state keyed by its own id", () => {
    /** A typed draft: dirty, so only the setup state decides its adoption. */
    function typedDraft(
      setup: Pick<
        LandingDraftTab,
        "sandboxSetupFixFile" | "sandboxSetupOrigin"
      >,
    ): string {
      const id = useLandingDraftStore.getState().createDraft(null);
      useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.map((draft) =>
          draft.id === id ? { ...draft, ...setup } : draft,
        ),
      }));
      useLandingDraftStore
        .getState()
        .setDraftContent(id, TYPED_CONTENT, { from: 1, to: 2 });
      return id;
    }

    function stageOwnSandbox(id: string): void {
      useStagedSandboxStore
        .getState()
        .stage(landingDraftOwnSurfaceKey(id), STAGED_NEW_TARGET);
    }

    it("is never offered to the mirror while it holds a fix file, an origin or an own-key stage", () => {
      const ordinary = typedDraft({});
      typedDraft({
        sandboxSetupFixFile: {
          environmentId: "env-1",
          versionId: "version-1",
          buildId: "build-1",
          nodeId: "node-1",
        },
      });
      typedDraft({ sandboxSetupOrigin: SETUP_ORIGIN });
      stageOwnSandbox(typedDraft({}));
      const cleared = typedDraft({});
      stageOwnSandbox(cleared);
      useStagedSandboxStore
        .getState()
        .clear(landingDraftOwnSurfaceKey(cleared));

      expect(collectUnadoptedLandingDrafts().map((draft) => draft.id)).toEqual([
        ordinary,
        cleared,
      ]);
    });

    it("adopts on the next sync once its own stage clears with no origin left", async () => {
      const hostId = "host-setup-expiry";
      const upserts: string[] = [];
      bindLandingAdoptionHost(hostId);
      const storeId = checkedLandingHost(hostId);
      const session = acquireDraftMirrorSession({
        hostId,
        client: withDraftTestRequestMethods({
          request: (method: string, params: unknown) => {
            if (method === "drafts.list") {
              return Promise.resolve({
                drafts: [],
                tombstones: [],
                storeId,
                snapshotSeq: 0,
                scopeId: null,
              });
            }
            if (method === "drafts.upsert") {
              const write = (params as { readonly draft: DraftWrite }).draft;
              upserts.push(write.draftId);
              return Promise.resolve({
                draft: {
                  ...frozenLandingHostDocument(write.draftId, 1, null),
                  ownerHostId: hostId,
                  adoption: { state: "adopted", hostId },
                },
              });
            }
            return Promise.reject(new Error(`unexpected ${method}`));
          },
        }) as never,
        streamClient: fakeDraftStreamClient(),
        timing: { debounceMs: 0, maxWaitMs: 0 },
      });
      const id = typedDraft({});
      stageOwnSandbox(id);

      await adoptUnadoptedLandingDraftsForHost(hostId, null);
      await session.flush([id]);
      expect(upserts).toEqual([]);

      useStagedSandboxStore.getState().clear(landingDraftOwnSurfaceKey(id));
      await adoptUnadoptedLandingDraftsForHost(hostId, null);
      await session.flush([id]);
      expect(
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
          ?.adoption,
      ).toEqual({ state: "adopted", hostId });
      expect(upserts).toEqual([id]);
    });
  });

  it("adopted drafts upsert to that host; dropLocalMirror does not host-delete", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    adoptLandingDraft(id, "host-a");
    useLandingDraftStore.getState().setDraftContent(
      id,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "x" }] },
        ],
      },
      { from: 1, to: 2 },
    );
    expect(
      collectLandingDirtyWrites("host-a").map((row) => row.draft.id),
    ).toEqual([id]);
    useLandingDraftStore.getState().dropLocalMirror(id);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("keeps empty mirrors in memory while the persistence projection omits excess rows", () => {
    const unadopted = useLandingDraftStore.getState().createDraft(null);
    // Older than every unmarked mirror, but marked: never trimmed.
    useLandingDraftStore.setState((state) => ({
      drafts: [
        ...state.drafts,
        {
          id: "marked-oldest",
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: -1,
          settings: null,
          composerMode: "chat",
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
          adoption: { state: "adopted", hostId: "host-a" },
          origin: "own",
          intro: {
            kind: "task",
            badgeColor: null,
            openedAt: 1,
            accountId: null,
            hostId: null,
          },
        },
      ],
    }));
    for (let index = 0; index < MAX_LOCAL_ADOPTED_LANDING_MIRRORS; index += 1) {
      useLandingDraftStore.setState((state) => ({
        drafts: [
          ...state.drafts,
          {
            id: `adopted-${index}`,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: index,
            settings: null,
            composerMode: "chat",
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted", hostId: "host-a" },
            origin: "own",
          },
        ],
      }));
    }
    const incoming: DraftDocument = {
      draftId: "from-host",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 99,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    applyLandingHostDocument(incoming, EMPTY_LANDING_DRAFT_CONTENT);
    const ids = useLandingDraftStore.getState().drafts.map((d) => d.id);
    expect(ids).toContain(unadopted);
    expect(ids).toContain("from-host");
    expect(ids).toContain("adopted-0");
    expect(persistedLandingDraftIds()).not.toContain("adopted-0");
    // Marked rows are saved under a key of their own.
    expect(
      window.localStorage.getItem(`${LANDING_DRAFT_PERSIST_KEY}:device-only`),
    ).toContain('"id":"marked-oldest"');
    // The resume exemption is for the draft open here: the person opens it.
    useLandingDraftStore.getState().openDraft("adopted-0");
    useLandingDraftStore.getState().clearActiveDraft();
    expect(persistedLandingDraftIds()).toContain("adopted-0");
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === "adopted-0" ? { ...draft, closed: true } : draft,
      ),
    }));
    expect(persistedLandingDraftIds()).not.toContain("adopted-0");
  });

  describe("browser reload with an empty overflow draft", () => {
    beforeEach(async () => {
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      __resetTabSyncCoordinatorForTesting();
      const ready = Promise.resolve();
      installTabSyncCoordinator({ readyPromise: ready });
      await ready;
    });

    afterEach(() => {
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      __resetTabSyncCoordinatorForTesting();
    });

    it.each(["present", "absent", "tombstoned", "superseded"] as const)(
      "keeps the saved split until the owner lists the omitted draft as %s",
      async (outcome) => {
        const [oldest, retained, ...newer] = listedWebLandingDrafts(32);
        const rows = [oldest, retained, ...newer];
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);
        useLandingDraftStore.getState().openDraft(oldest.draftId);
        const left: TabRef = { kind: "draft", id: oldest.draftId };
        const right = openSplitTaskTab();
        expect(
          tabCommandCoordinator.pairTabs({
            left,
            right,
            focusedRef: right,
            splitId: "saved-web-split",
            leftRatio: 0.6,
          }),
        ).toBe(true);
        expect(persistedLandingDraftIds()).toContain(oldest.draftId);

        await reloadWebLandingAndTabs();
        const layoutItem = () =>
          findStripItemForRef(useTabsStore.getState(), right);
        const split = {
          kind: "split",
          id: "saved-web-split",
          left: { kind: "tab", ref: left },
          right: { kind: "tab", ref: right },
        };
        expect(
          useLandingDraftStore
            .getState()
            .drafts.some(({ id }) => id === left.id),
        ).toBe(true);
        expect(layoutItem()).toMatchObject(split);
        await listDraftsOnHost([], [], "unrelated-host");
        expect(layoutItem()).toMatchObject(split);
        // A local write and a second reload before the owner answers still
        // leave this view waiting on the same body.
        useLandingDraftStore.getState().clearActiveDraft();
        await reloadWebLandingAndTabs();
        expect(layoutItem()).toMatchObject(split);

        const successor = {
          ...landingDocument("web-draft-successor", 2, "Replacement draft"),
          supersedes: oldest.draftId,
        };
        const listed = [retained, ...newer];
        if (outcome === "present") listed.unshift(oldest);
        if (outcome === "superseded")
          listed.unshift({ ...successor, lastTouchedAt: 32 });
        await listDraftsOnHost(
          listed,
          outcome === "tombstoned" ? [oldest.draftId] : [],
          OWNER_HOST_ID,
        );
        expect(useLandingDraftStore.getState().omittedDrafts.has(left.id)).toBe(
          false,
        );
        if (outcome === "present") {
          expect(layoutItem()).toMatchObject(split);
          expect(tabSourceRefs()).toContainEqual(left);
        } else if (outcome === "superseded") {
          expect(layoutItem()).toMatchObject({
            ...split,
            left: {
              kind: "tab",
              ref: { kind: "draft", id: successor.draftId },
            },
          });
          expect(landingDraftIsRetired(left.id)).toBe(true);
        } else {
          expect(layoutItem()).toMatchObject({ kind: "tab", ref: right });
          expect(tabSourceRefs()).not.toContainEqual(left);
          expect(landingDraftIsRetired(left.id)).toBe(outcome === "tombstoned");
        }
      },
    );

    it("restores a saved view by the serving computer, not by a sandbox the order names for a new task", async () => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: OWNER_HOST_ID,
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
        readyComputers: [OWNER_HOST_ID],
      });
      accountFactsOverride.current = accountFacts({
        hosts: [sandboxOption("own-sandbox", "awake", "me", false)],
        servingHostId: null,
        unleased: [],
      });
      try {
        const [oldest, retained, ...newer] = listedLegacyWebLandingDrafts(32);
        const rows = [
          { ...oldest, portable: { ...oldest.portable, closed: true } },
          retained,
          ...newer,
        ];
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);
        useLandingDraftStore.getState().openDraft(oldest.draftId);
        useLandingDraftStore.getState().clearActiveDraft();
        useLandingDraftStore.setState({ resumeDraftId: null });
        omitLegacyListedDraft(oldest.draftId);
        await reloadWebLandingAndTabs();

        await listDraftsOnHost(rows, [], OWNER_HOST_ID);

        const restored = useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === oldest.draftId);
        expect(restored?.closed).toBe(true);
        expect(restored?.pendingView).toBeUndefined();
      } finally {
        resetAccountFacts();
      }
    });

    it.each([
      { closed: false, placement: "foreign before listing" },
      { closed: true, placement: "foreign before listing" },
      { closed: false, placement: "foreign after listing" },
      { closed: true, placement: "foreign after listing" },
      { closed: false, placement: "owner after listing" },
      { closed: true, placement: "owner after listing" },
    ])(
      "reconciles a saved view with closed=$closed and placement $placement",
      async ({ closed, placement }) => {
        const [oldest, retained, ...newer] = listedLegacyWebLandingDrafts(32);
        const rows = [
          { ...oldest, portable: { ...oldest.portable, closed: !closed } },
          retained,
          ...newer,
        ];
        bindLandingAdoptionHost("placement-host");
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);
        const store = useLandingDraftStore.getState();
        if (closed) store.closeDraft(oldest.draftId);
        else store.openDraft(oldest.draftId);
        store.clearActiveDraft();
        useLandingDraftStore.setState({ resumeDraftId: null });
        omitLegacyListedDraft(oldest.draftId);
        expect(persistedLandingDraftIds()).not.toContain(oldest.draftId);

        await reloadWebLandingAndTabs();
        expect(
          useLandingDraftStore
            .getState()
            .drafts.some(({ id }) => id === oldest.draftId),
        ).toBe(false);
        if (placement === "foreign before listing")
          bindLandingAdoptionHost("placement-host");
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);

        const restored = () =>
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === oldest.draftId);
        expect(restored()).toMatchObject({
          closed,
          content: oldest.portable.content,
        });
        if (placement !== "foreign before listing") {
          expect(restored()?.pendingView).toEqual({
            kind: "host-closed",
            closed: !closed,
          });
          bindLandingAdoptionHost(
            placement === "owner after listing"
              ? OWNER_HOST_ID
              : "placement-host",
          );
        }
        const resolvedClosed =
          placement === "owner after listing" ? !closed : closed;
        expect(restored()?.closed).toBe(resolvedClosed);
        expect(restored()?.pendingView).toBeUndefined();
        expect(
          useLandingDraftStore.getState().omittedDrafts.has(oldest.draftId),
        ).toBe(false);
        const ref: TabRef = { kind: "draft", id: oldest.draftId };
        expect(
          tabSourceRefs().some(
            (source) => tabRefKey(source) === tabRefKey(ref),
          ),
        ).toBe(
          !resolvedClosed && !(placement === "owner after listing" && closed),
        );
      },
    );

    it.each([
      {
        flow: "owner closes",
        order: "owner then replica",
        expectedClosed: true,
      },
      {
        flow: "owner closes",
        order: "replica then owner",
        expectedClosed: false,
      },
      {
        flow: "queued close",
        order: "owner then replica",
        expectedClosed: true,
      },
    ] as const)(
      "matches sequential and batched $flow delivery ($order) for a bound owner after reload",
      async ({ flow, order, expectedClosed }) => {
        const [oldest, ...newer] = listedLegacyWebLandingDrafts(32);
        const rows = [oldest, ...newer];
        const ownerDocument = {
          ...oldest,
          portable: {
            ...oldest.portable,
            closed: flow === "owner closes",
          },
        };
        const replicaDocument = {
          ...oldest,
          revision: 0,
          origin: "replica" as const,
          publication: { ...oldest.publication, publishedRevision: null },
        };
        const documents =
          order === "owner then replica"
            ? [ownerDocument, replicaDocument]
            : [replicaDocument, ownerDocument];

        const prepare = async (): Promise<void> => {
          useLandingDraftStore.setState(
            useLandingDraftStore.getInitialState(),
            true,
          );
          useTabsStore.setState(useTabsStore.getInitialState(), true);
          resetDraftMirrorCoordinatorForTests();
          await listDraftsOnHost(rows, [], OWNER_HOST_ID);
          omitLegacyListedDraft(oldest.draftId);
          expect(persistedLandingDraftIds()).not.toContain(oldest.draftId);
          await reloadWebLandingAndTabs();
          if (flow === "queued close") {
            useLandingDraftStore.getState().closeDraft(oldest.draftId);
            await reloadWebLandingAndTabs();
          }
          expect(
            useLandingDraftStore.getState().omittedDrafts.get(oldest.draftId),
          ).toMatchObject({
            adoptionHostId: OWNER_HOST_ID,
            closed: flow === "queued close" ? "requested" : false,
          });
          bindLandingAdoptionHost(OWNER_HOST_ID);
        };

        const apply = (batched: boolean): void => {
          if (batched) {
            expect(applyLandingHostDocuments(documents)).toEqual([
              { taken: true },
              { taken: true },
            ]);
            return;
          }
          for (const document of documents)
            expect(
              applyLandingHostDocument(document, document.portable.content),
            ).toBe(true);
        };

        const assertApplied = (): void => {
          const restored = useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === oldest.draftId);
          expect(
            useLandingDraftStore.getState().omittedDrafts.has(oldest.draftId),
          ).toBe(false);
          expect(restored?.closed).toBe(expectedClosed);
          if (flow === "queued close")
            expect(landingDraftIsDirty(oldest.draftId)).toBe(true);
        };

        await prepare();
        apply(false);
        assertApplied();

        await prepare();
        apply(true);
        assertApplied();
      },
    );

    it.each([
      { view: "close", bindBeforeBody: false },
      { view: "reopen", bindBeforeBody: false },
      { view: "pending close", bindBeforeBody: false },
      { view: "pending close", bindBeforeBody: true },
    ])(
      "keeps a clean $view local through a second reload (early bind: $bindBeforeBody)",
      async ({ view, bindBeforeBody }) => {
        const [oldest, retained, ...newer] = listedLegacyWebLandingDrafts(32);
        const closed = view !== "reopen";
        const rows = [
          { ...oldest, portable: { ...oldest.portable, closed: !closed } },
          retained,
          ...newer,
        ];
        bindLandingAdoptionHost("placement-host");
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);
        const store = useLandingDraftStore.getState();
        if (view === "close") store.closeDraft(oldest.draftId);
        if (view === "reopen") store.openDraft(oldest.draftId);
        store.clearActiveDraft();
        useLandingDraftStore.setState({ resumeDraftId: null });
        omitLegacyListedDraft(oldest.draftId);
        expect(persistedLandingDraftIds()).not.toContain(oldest.draftId);

        await reloadWebLandingAndTabs();
        if (view === "pending close")
          useLandingDraftStore.getState().closeDraft(oldest.draftId);
        if (bindBeforeBody) bindLandingAdoptionHost("placement-host");
        recordClosedHeaderTab({
          kind: "draft",
          draftId: oldest.draftId,
          hostId: OWNER_HOST_ID,
          index: 0,
        });
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);
        expect(persistedLandingDraftIds()).toContain(oldest.draftId);

        await reloadWebLandingAndTabs();
        expect(landingDraftIsDirty(oldest.draftId)).toBe(false);
        expect(await recordOwnerListingWrites(rows, oldest.draftId)).toEqual(
          [],
        );
        bindLandingAdoptionHost("placement-host");
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === oldest.draftId),
        ).toMatchObject({ closed });
      },
    );

    it.each([false, true])(
      "sends an unsent body with the owner's closed flag after reload (local close and reopen: %s)",
      async (toggleLocalView) => {
        const [oldest, retained, ...newer] = listedWebLandingDrafts(32);
        const rows = [
          { ...oldest, portable: { ...oldest.portable, closed: true } },
          retained,
          ...newer,
        ];
        bindLandingAdoptionHost("placement-host");
        await listDraftsOnHost(rows, [], OWNER_HOST_ID);
        useLandingDraftStore.getState().openDraft(oldest.draftId);
        useLandingDraftStore.getState().clearActiveDraft();
        useLandingDraftStore.setState({ resumeDraftId: null });
        expect(persistedLandingDraftIds()).not.toContain(oldest.draftId);

        await reloadWebLandingAndTabs();
        await recordOwnerListingWrites(rows, oldest.draftId);
        resetDraftMirrorCoordinatorForTests();
        const edit = landingDocument(oldest.draftId, 1, "Unsent edit").portable
          .content;
        useLandingDraftStore
          .getState()
          .setDraftContent(oldest.draftId, edit, null);
        expect(persistedLandingDraftIds()).toContain(oldest.draftId);

        await reloadWebLandingAndTabs();
        bindLandingAdoptionHost("placement-host");
        expect(landingDraftIsDirty(oldest.draftId)).toBe(true);
        if (toggleLocalView) {
          const store = useLandingDraftStore.getState();
          store.closeDraft(oldest.draftId);
          expect(tabSourceRefs()).not.toContainEqual({
            kind: "draft",
            id: oldest.draftId,
          });
          store.openDraft(oldest.draftId);
          expect(tabSourceRefs()).toContainEqual({
            kind: "draft",
            id: oldest.draftId,
          });
        }
        const writes = await recordOwnerListingWrites(rows, oldest.draftId);
        expect(writes).toHaveLength(1);
        expect(writes[0].portable).toMatchObject({
          content: edit,
          closed: true,
        });
        expect(
          useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === oldest.draftId),
        ).toMatchObject({ content: edit, closed: false });
        expect(landingDraftIsDirty(oldest.draftId)).toBe(false);
      },
    );
  });

  it("always persists active and dirty mirrors outside the synced own-mirror budget", () => {
    const clean = Array.from(
      { length: MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 2 },
      (_, index) => ({
        id: `budget-clean-${index}`,
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        lastTouchedAt: index,
        settings: null,
        composerMode: "chat" as const,
        workspace: emptyLandingDraftWorkspaceSnapshot(),
        ...freshLandingMirrorState(),
        adoption: { state: "adopted" as const, hostId: "host-a" },
        origin: "own" as const,
      }),
    );
    const activeId = "budget-active";
    const dirtyId = "budget-dirty";
    const mirror = (
      id: string,
      generation: number,
      syncedGeneration: number,
    ) => ({
      id,
      content: EMPTY_LANDING_DRAFT_CONTENT,
      selection: null,
      lastTouchedAt: -1,
      settings: null,
      composerMode: "chat" as const,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      ...freshLandingMirrorState(),
      generation,
      syncedGeneration,
      adoption: { state: "adopted" as const, hostId: "host-a" },
      origin: "own" as const,
    });
    useLandingDraftStore.setState({
      drafts: [...clean, mirror(activeId, 0, 0), mirror(dirtyId, 1, 0)],
      activeDraftId: activeId,
    });

    const persistedIds = persistedLandingDraftIds();
    expect(persistedIds).toContain(activeId);
    expect(persistedIds).toContain(dirtyId);
    expect(persistedIds).not.toContain("budget-clean-0");
    expect(persistedIds).not.toContain("budget-clean-1");
    expect(persistedIds).toContain("budget-clean-31");
  });

  it("keeps a content-bearing image mirror in the persistence projection", () => {
    const hash = "ab".repeat(32);
    const imageContent = {
      type: "doc" as const,
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "img-1",
            fileName: "shot.png",
            hash,
            mimeType: "image/png",
          },
        },
      ],
    };
    useLandingDraftStore.setState({
      drafts: [
        {
          id: "with-images",
          content: imageContent,
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
          adoption: { state: "adopted", hostId: "host-a" },
          origin: "own",
        },
      ],
      activeDraftId: null,
    });
    for (let index = 0; index < MAX_LOCAL_ADOPTED_LANDING_MIRRORS; index += 1) {
      useLandingDraftStore.setState((state) => ({
        drafts: [
          ...state.drafts,
          {
            id: `adopted-${index}`,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: index + 1,
            settings: null,
            composerMode: "chat",
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted", hostId: "host-a" },
            origin: "own",
          },
        ],
      }));
    }
    const incoming: DraftDocument = {
      draftId: "from-host",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 99,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    applyLandingHostDocument(incoming, EMPTY_LANDING_DRAFT_CONTENT);
    const ids = useLandingDraftStore.getState().drafts.map((d) => d.id);
    expect(ids).toContain("with-images");
    expect(ids).toContain("from-host");
    expect(ids).toContain("adopted-0");
    const persistedIds = persistedLandingDraftIds();
    expect(persistedIds).toContain("with-images");
    expect(persistedIds).not.toContain("adopted-0");
    expect(persistedIds).toContain("adopted-29");
    const retained = useLandingDraftStore
      .getState()
      .drafts.find((draft) => draft.id === "with-images");
    expect(retained?.content).toEqual(imageContent);
  });

  it("keeps a recovery-referenced empty mirror in memory past the cap", () => {
    const referencedId = "recovery-draft";
    useLandingDraftStore.setState({
      drafts: [
        {
          id: referencedId,
          content: EMPTY_LANDING_DRAFT_CONTENT,
          selection: null,
          lastTouchedAt: 0,
          settings: null,
          workspace: emptyLandingDraftWorkspaceSnapshot(),
          ...freshLandingMirrorState(),
          adoption: { state: "adopted", hostId: "host-a" },
          origin: "own",
        },
      ],
      activeDraftId: null,
    });
    recordClosedHeaderTab({
      kind: "draft",
      draftId: referencedId,
      hostId: "host-a",
      index: 0,
    });
    for (let index = 0; index < MAX_LOCAL_ADOPTED_LANDING_MIRRORS; index += 1) {
      useLandingDraftStore.setState((state) => ({
        drafts: [
          ...state.drafts,
          {
            id: `adopted-${index}`,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: index + 1,
            settings: null,
            composerMode: "chat",
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted", hostId: "host-a" },
            origin: "own",
          },
        ],
      }));
    }
    const incoming: DraftDocument = {
      draftId: "from-host",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 99,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };

    applyLandingHostDocument(incoming, EMPTY_LANDING_DRAFT_CONTENT);

    const ids = useLandingDraftStore.getState().drafts.map((draft) => draft.id);
    expect(ids).toContain(referencedId);
    expect(ids).toContain("from-host");
    expect(ids).toContain("adopted-0");
  });

  it("does not count replica mirrors toward the cap, even when applying one more replica document", () => {
    for (
      let index = 0;
      index <= MAX_LOCAL_ADOPTED_LANDING_MIRRORS;
      index += 1
    ) {
      useLandingDraftStore.setState((state) => ({
        drafts: [
          ...state.drafts,
          {
            id: `replica-${index}`,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: index,
            settings: null,
            composerMode: "chat",
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted", hostId: "host-b" },
            origin: "replica",
          },
        ],
      }));
    }
    // Seeded MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 1 clean replica rows - already
    // more than the cap, but replicas are never counted toward it.
    const incoming: DraftDocument = {
      draftId: "from-host-replica",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 999,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-b",
      origin: "replica",
      adoption: { state: "adopted", hostId: "host-b" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    applyLandingHostDocument(incoming, EMPTY_LANDING_DRAFT_CONTENT);
    const ids = useLandingDraftStore.getState().drafts.map((d) => d.id);
    expect(ids).toHaveLength(MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 2);
    for (
      let index = 0;
      index <= MAX_LOCAL_ADOPTED_LANDING_MIRRORS;
      index += 1
    ) {
      expect(ids).toContain(`replica-${index}`);
    }
    expect(ids).toContain("from-host-replica");
  });

  it("keeps an older own mirror while a full listing identifies the restored replicas", async () => {
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "saved draft" }] },
      ],
    };
    const own = frozenLandingHostDocument("own", 1, null);
    const hostId = own.ownerHostId;
    const documents = Array.from(
      { length: MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 1 },
      (_, index) => ({
        ...own,
        draftId: index === 0 ? own.draftId : `replica-${index}`,
        ownerHostId: index === 0 ? hostId : "replica-owner",
        origin: index === 0 ? ("own" as const) : ("replica" as const),
        lastTouchedAt: index + 1,
        portable: {
          ...own.portable,
          content: index === 0 ? EMPTY_LANDING_DRAFT_CONTENT : content,
        },
      }),
    );
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      activeLandingDraftId: null,
      landingDrafts: documents.map((document, index) => ({
        id: document.draftId,
        mirrorHostId: document.ownerHostId,
        lastTouchedAt: document.lastTouchedAt,
        content:
          index === 0
            ? { type: "doc", content: [{ type: "paragraph" }] }
            : content,
        selection: null,
        settings: null,
        workspace: null,
        closed: false,
      })),
    });
    const rows = () => useLandingDraftStore.getState().drafts;
    expect(rows().map(({ origin }) => origin)).toEqual(
      documents.map(() => null),
    );
    acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string) =>
          method === "drafts.list"
            ? Promise.resolve({
                drafts: documents,
                tombstones: [],
                snapshotSeq: 1,
              })
            : Promise.reject(new Error(`unexpected ${method}`)),
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(rows().filter(({ origin }) => origin === "replica")).toHaveLength(
        MAX_LOCAL_ADOPTED_LANDING_MIRRORS,
      );
    });
    expect(rows().find(({ id }) => id === own.draftId)).toMatchObject({
      origin: "own",
      closed: false,
    });
  });

  it("keeps empty own mirrors in memory when a replica arrives past the cap", () => {
    for (
      let index = 0;
      index <= MAX_LOCAL_ADOPTED_LANDING_MIRRORS;
      index += 1
    ) {
      useLandingDraftStore.setState((state) => ({
        drafts: [
          ...state.drafts,
          {
            id: `own-${index}`,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: index,
            settings: null,
            composerMode: "chat",
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted", hostId: "host-a" },
            origin: "own",
          },
        ],
      }));
    }
    // The incoming replica is outside the own-mirror projection budget.
    const incoming: DraftDocument = {
      draftId: "from-host-replica-trigger",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 999,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-b",
      origin: "replica",
      adoption: { state: "adopted", hostId: "host-b" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    applyLandingHostDocument(incoming, EMPTY_LANDING_DRAFT_CONTENT);
    const ids = useLandingDraftStore.getState().drafts.map((d) => d.id);
    for (
      let index = 0;
      index <= MAX_LOCAL_ADOPTED_LANDING_MIRRORS;
      index += 1
    ) {
      expect(ids).toContain(`own-${index}`);
    }
    expect(ids).toContain("from-host-replica-trigger");
    expect(ids.filter((id) => id.startsWith("own-"))).toHaveLength(
      MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 1,
    );
    const persistedIds = persistedLandingDraftIds();
    expect(persistedIds).not.toContain("own-0");
    for (
      let index = 1;
      index <= MAX_LOCAL_ADOPTED_LANDING_MIRRORS;
      index += 1
    ) {
      expect(persistedIds).toContain(`own-${index}`);
    }
    expect(persistedIds).toContain("from-host-replica-trigger");
  });

  /** Apply the host's listing of its own clean drafts, in the order given. */
  async function applyOwnListing(
    drafts: ReadonlyArray<{
      readonly id: string;
      readonly content: DraftComposerPortable["content"];
    }>,
  ): Promise<void> {
    const listingApplied = Promise.withResolvers<void>();
    const stream: IStreamSession = {
      sendClientFrame: () => undefined,
      onServerFrame: () => undefined,
      onStatusChange: () => undefined,
      hasSentOpenRequest: () => false,
      requestReconnect: () => undefined,
      close: () => undefined,
      getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
    };
    const streamClient = {
      subscribeAtVersion: () => {
        listingApplied.resolve();
        return stream;
      },
    } as never;
    const base = frozenLandingHostDocument("listed", 1, null);
    const documents = drafts.map(({ id, content }, index) => ({
      ...base,
      draftId: id,
      lastTouchedAt: index + 1,
      portable: { ...base.portable, content },
    }));
    acquireDraftMirrorSession({
      hostId: base.ownerHostId,
      client: withDraftTestRequestMethods({
        request: (method: string) =>
          method === "drafts.list"
            ? Promise.resolve({
                drafts: documents,
                tombstones: [],
                snapshotSeq: 1,
              })
            : Promise.reject(new Error(`unexpected ${method}`)),
      }) as never,
      streamClient,
      timing: undefined,
    });
    await listingApplied.promise;
    await settleLandingAppliesForTests();
    expect(
      useLandingDraftStore.getState().drafts.map(({ id }) => id),
    ).toContain(drafts.at(-1)?.id);
  }

  function listedText(id: string) {
    return {
      id,
      content: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: id }] }],
      },
    };
  }

  it("keeps every listed own draft with text in the store and the Drafts list past the cap", async () => {
    const listed = Array.from(
      { length: MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 5 },
      (_, index) => listedText(`text-${index}`),
    );

    await applyOwnListing(listed);

    const ids = listed.map(({ id }) => id).sort();
    expect(persistedLandingDraftIds().sort()).toEqual(ids);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.map(({ id }) => id)
        .sort(),
    ).toEqual(ids);
    const savedProjection = window.localStorage.getItem(
      LANDING_DRAFT_PERSIST_KEY,
    );
    if (savedProjection === null)
      throw new Error("expected the local landing projection");
    resetDraftMirrorCoordinatorForTests();
    useLandingDraftStore.setState({
      drafts: [],
      omittedDrafts: new Map(),
      activeDraftId: null,
    });
    window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, savedProjection);
    await useLandingDraftStore.persist.rehydrate();
    const inventory = renderHook(() =>
      useDraftInventory({ surface: "landing", activeDraftId: null }, "current"),
    );
    expect(inventory.result.current.map(({ id }) => id)).toEqual(
      [...listed].reverse().map(({ id }) => id),
    );
    inventory.unmount();
  });

  it("keeps text rows in the local projection while empty overflow rows may be omitted", async () => {
    const text = [0, 1, 2].map((index) => listedText(`text-${index}`));
    const empty = Array.from(
      { length: MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 2 },
      (_, index) => ({
        id: `empty-${index}`,
        content: EMPTY_LANDING_DRAFT_CONTENT,
      }),
    );

    await applyOwnListing([...text, ...empty]);

    expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual(
      [...text, ...empty].map(({ id }) => id),
    );
    const persistedIds = persistedLandingDraftIds();
    for (const row of text) expect(persistedIds).toContain(row.id);
    const inventory = renderHook(() =>
      useDraftInventory({ surface: "landing", activeDraftId: null }, "current"),
    );
    expect(inventory.result.current.map(({ id }) => id)).toEqual(
      [...text].reverse().map(({ id }) => id),
    );
    inventory.unmount();
  });

  it("reapplies a full own-draft listing without losing the oldest open mirror", async () => {
    const hostId = "host-many-own-drafts";
    const content = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "saved draft" }] },
      ],
    };
    const documents = Array.from(
      { length: MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 1 },
      (_, index) => {
        const row = frozenLandingHostDocument(`own-list-${index}`, 1, null);
        return {
          ...row,
          ownerHostId: hostId,
          adoption: { state: "adopted" as const, hostId },
          lastTouchedAt: index,
          portable: { ...row.portable, content },
        };
      },
    );
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      activeLandingDraftId: null,
      landingDrafts: documents.map((document) => ({
        id: document.draftId,
        mirrorHostId: hostId,
        lastTouchedAt: document.lastTouchedAt,
        content,
        selection: null,
        settings: null,
        workspace: null,
        closed: false,
      })),
    });
    await listDraftsOnHost(documents, [], hostId);
    const rows = useLandingDraftStore.getState().drafts;
    expect(rows.filter(({ origin }) => origin === "own")).toHaveLength(
      MAX_LOCAL_ADOPTED_LANDING_MIRRORS + 1,
    );
    expect(rows.map(({ id }) => id)).toContain("own-list-0");
    expect(persistedLandingDraftIds().sort()).toEqual(
      documents.map(({ draftId }) => draftId).sort(),
    );
    // The newest is open here and the older mirrors are kept, closed on this
    // device only; opening the oldest by hand brings its tab back.
    useLandingDraftStore.getState().openDraft("own-list-0");
    const { result } = renderHook(() =>
      useHeaderTabForRef({ kind: "draft", id: "own-list-0" }),
    );
    expect(result.current).toMatchObject({ kind: "draft", id: "own-list-0" });
  });

  it("restores a host-held landing draft from a fresh listing in the Drafts control with no tab", async () => {
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    const hostOnly = frozenLandingHostDocument("host-only-draft", 1, null);
    await listDraftsOnHost([hostOnly], [], hostOnly.ownerHostId);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
    const { result } = renderHook(() =>
      useHeaderTabForRef({ kind: "draft", id: "host-only-draft" }),
    );
    expect(result.current).toBeNull();
    expect(useLandingDraftStore.getState().drafts[0]).toMatchObject({
      id: "host-only-draft",
      closedOnThisDevice: true,
    });
  });

  it("keeps tombstoned drafts gone and leaves host-closed drafts out of the strip", async () => {
    const deleted = frozenLandingHostDocument("listed-deleted", 1, null);
    applyLandingHostDocument(deleted, deleted.portable.content);
    const closed = frozenLandingHostDocument("listed-closed", 2, null);
    await listDraftsOnHost(
      [{ ...closed, portable: { ...closed.portable, closed: true } }],
      [deleted.draftId],
      closed.ownerHostId,
    );
    const rows = useLandingDraftStore.getState().drafts;
    expect(rows.map(({ id }) => id)).toEqual(["listed-closed"]);
    expect(rows[0]?.closed).toBe(true);
    const { result } = renderHook(() =>
      useHeaderTabForRef({ kind: "draft", id: "listed-closed" }),
    );
    expect(result.current).toBeNull();
  });

  it("adopts a landing draft created after bind on the first dirty sync, not on bind", async () => {
    bindLandingAdoptionHost("host-a");
    const id = useLandingDraftStore.getState().createDraft(null);
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "unadopted" });
    // A sync for some other draft (empty wanted set) must not adopt this one.
    await adoptUnadoptedLandingDraftsForHost("host-a", new Set());
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "unadopted" });

    useLandingDraftStore.getState().setDraftContent(
      id,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      },
      { from: 1, to: 6 },
    );
    expect(collectUnadoptedLandingDrafts().map((d) => d.id)).toEqual([id]);
    expect(collectLandingDirtyWrites("host-a")).toEqual([]);

    await adoptUnadoptedLandingDraftsForHost("host-b", null);
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "unadopted" });

    await adoptUnadoptedLandingDraftsForHost("host-a", new Set([id]));
    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "adopted", hostId: "host-a" });
    expect(
      collectLandingDirtyWrites("host-a").map((row) => row.draft.id),
    ).toEqual([id]);
  });

  it("does not adopt a landing draft onto an unconfirmed computer whose placement changed before admission finished", async () => {
    const listAnswer = Promise.withResolvers<{
      drafts: DraftDocument[];
      tombstones: [];
      snapshotSeq: number;
      scopeId: null;
    }>();
    const listStarted = Promise.withResolvers<void>();
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "landing-unconfirmed-switch",
      handlers: {},
    });
    const spine = new HostClient({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: MIRROR_ACCOUNT,
          username: MIRROR_ACCOUNT,
          providerHandle: null,
        },
      }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    messenger.setHandlerAtVersion(
      "drafts.list",
      DRAFT_LIST_OPTIONS.callerVersion,
      () => {
        listStarted.resolve();
        return listAnswer.promise;
      },
    );

    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(id, TYPED_CONTENT, null);
    bindLandingAdoptionHost("host-a");
    acquireDraftMirrorSession({
      hostId: "host-a",
      client,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    await listStarted.promise;

    const adopting = adoptUnadoptedLandingDraftsForHost("host-a", null);
    bindLandingAdoptionHost("host-other");
    listAnswer.resolve({
      drafts: [],
      tombstones: [],
      snapshotSeq: 0,
      scopeId: null,
    });
    await adopting;

    expect(
      useLandingDraftStore.getState().drafts.find((d) => d.id === id)?.adoption,
    ).toEqual({ state: "unadopted" });
    spine.setRequestContext(null);
  });

  it("does not upsert a draft after its account changes during adoption", async () => {
    const listed = Promise.withResolvers<void>();
    let upserts = 0;
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "landing-stale-adoption",
      handlers: {},
    });
    const spine = new HostClient({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: MIRROR_ACCOUNT,
          username: MIRROR_ACCOUNT,
          providerHandle: null,
        },
      }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    messenger.setHandlerAtVersion(
      "drafts.list",
      DRAFT_LIST_OPTIONS.callerVersion,
      () => {
        listed.resolve();
        return { drafts: [], tombstones: [], snapshotSeq: 0, scopeId: null };
      },
    );
    messenger.setHandlerAtVersion(
      "drafts.upsert",
      RELEASED_DRAFT_UPSERT_OPTIONS.callerVersion,
      () => {
        upserts += 1;
        throw new Error("stale account must not upsert");
      },
    );
    // The computer is the first account's own, so it is sent drafts at once.
    registerPersonalDraftComputers(MIRROR_ACCOUNT, ["host-a"]);
    bindLandingAdoptionHost("host-a");
    const session = acquireDraftMirrorSession({
      hostId: "host-a",
      client,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(id, TYPED_CONTENT, null);
    await listed.promise;

    const flushing = session.flush([id]);
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: "other-synthetic-owner",
          username: "other-synthetic-owner",
          providerHandle: null,
        },
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "other-synthetic-owner",
        userName: "other-synthetic-owner",
        email: "",
      },
      contextMetadata: {
        userId: "other-synthetic-owner",
        username: "other-synthetic-owner",
      },
    });
    await flushing;

    expect(upserts).toBe(0);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    spine.setRequestContext(null);
  });

  it("deleteDraft of an adopted landing draft calls drafts.delete before dropping the row", async () => {
    const deletes: string[] = [];
    acquireDraftMirrorSession({
      hostId: "host-a",
      client: withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.list") {
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: "scp_TESTDRAFTSSCOPEID000001",
            });
          }
          if (method === "drafts.delete") {
            deletes.push((params as { draftId: string }).draftId);
            return Promise.resolve({ deleted: true });
          }
          return Promise.reject(new Error(`unexpected ${String(method)}`));
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    await Promise.resolve();

    const id = useLandingDraftStore.getState().createDraft(null);
    adoptLandingDraft(id, "host-a");
    useLandingDraftStore.getState().deleteDraft(id);

    await vi.waitFor(() => {
      expect(deletes).toEqual([id]);
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("ignores a delete answer from the previous account lifetime", async () => {
    const answer = Promise.withResolvers<{ readonly deleted: true }>();
    let deleteStarted = false;
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "landing-stale-delete",
      handlers: {},
    });
    const spine = new HostClient({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => undefined },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: MIRROR_ACCOUNT,
          username: MIRROR_ACCOUNT,
          providerHandle: null,
        },
      }),
    );
    const client = spine.createRequester(mockLocalHostEntry);
    messenger.setHandlerAtVersion(
      "drafts.list",
      DRAFT_LIST_OPTIONS.callerVersion,
      () => ({ drafts: [], tombstones: [], snapshotSeq: 0, scopeId: null }),
    );
    messenger.setHandlerAtVersion(
      "drafts.delete",
      RELEASED_DRAFT_DELETE_AND_RETRACT_OPTIONS.callerVersion,
      () => {
        deleteStarted = true;
        return answer.promise;
      },
    );
    acquireDraftMirrorSession({
      hostId: "host-a",
      client,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    const id = useLandingDraftStore.getState().createDraft(null);
    adoptLandingDraft(id, "host-a");
    useLandingDraftStore.getState().deleteDraft(id);
    await vi.waitFor(() => expect(deleteStarted).toBe(true));

    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        identity: {
          userId: "other-synthetic-owner",
          username: "other-synthetic-owner",
          providerHandle: null,
        },
      }),
    );
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "other-synthetic-owner",
        userName: "other-synthetic-owner",
        email: "",
      },
      contextMetadata: {
        userId: "other-synthetic-owner",
        username: "other-synthetic-owner",
      },
    });
    await useLandingDraftStore.persist.rehydrate();
    applyLandingDraftDesktopProjection({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: {},
      landingDrafts: [
        {
          id,
          content: { type: "doc" },
          selection: null,
          lastTouchedAt: 2,
          settings: null,
          workspace: null,
          closed: true,
        },
      ],
      activeLandingDraftId: null,
    });

    answer.resolve({ deleted: true });
    await answer.promise;

    expect(
      useLandingDraftStore.getState().drafts.map(({ id: draftId }) => draftId),
    ).toContain(id);
    spine.setRequestContext(null);
  });

  it("keeps recovery when deleteDraft has no local mirror to destroy", () => {
    const id = "missing-local-draft";
    recordClosedHeaderTab({
      kind: "draft",
      draftId: id,
      hostId: "host-a",
      index: 0,
    });

    useLandingDraftStore.getState().deleteDraft(id);

    expect(useTabRecoveryHistory.getState().entries).toHaveLength(1);
  });

  it("prunes recovery when an authoritative host tombstone has no local mirror", () => {
    const id = "host-deleted-draft";
    recordClosedHeaderTab({
      kind: "draft",
      draftId: id,
      hostId: "host-a",
      index: 0,
    });

    useLandingDraftStore.getState().applyHostDelete(id);

    expect(useTabRecoveryHistory.getState().entries).toEqual([]);
  });

  it("inbound closed:true hides the draft locally and clears activeDraftId", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    useLandingDraftStore.getState().setDraftContent(
      id,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      },
      { from: 1, to: 6 },
    );
    adoptLandingDraft(id, "host-a");
    landingDraftRememberSynced(id, 1, Number.POSITIVE_INFINITY, {
      ownerHostId: "host-a",
    });
    expect(useLandingDraftStore.getState().activeDraftId).toBe(id);

    const incoming: Extract<DraftDocument, { readonly kind: "landing" }> = {
      draftId: id,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 2,
      lastTouchedAt: 99,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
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
            { type: "paragraph", content: [{ type: "text", text: "hello" }] },
          ],
        },
        selection: { from: 1, to: 6 },
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: true,
      },
    };
    applyLandingHostDocument(incoming, incoming.portable.content);

    const draft = useLandingDraftStore
      .getState()
      .drafts.find((row) => row.id === id);
    expect(draft?.closed).toBe(true);
    expect(useLandingDraftStore.getState().activeDraftId).toBeNull();
    expect(
      tabSourceRefs().some((ref) => ref.kind === "draft" && ref.id === id),
    ).toBe(false);
  });

  it("fences a host upsert whose image read finishes after landing deletion", async () => {
    const stream = controlledStream();
    const hostId = "host-late-image";
    const id = "late-image-landing";
    const hash = "ef".repeat(32);
    let releaseReadBlob:
      | ((response: { readonly ok: false; readonly reason: "missing" }) => void)
      | undefined;
    const readBlob = new Promise<{
      readonly ok: false;
      readonly reason: "missing";
    }>((resolve) => {
      releaseReadBlob = resolve;
    });
    let readBlobStarted = false;
    const client = withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.readBlob") {
          readBlobStarted = true;
          void params;
          return readBlob;
        }
        if (method === "drafts.delete")
          return Promise.resolve({ deleted: true });
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    });
    acquireDraftMirrorSession({
      hostId,
      client: client as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const initial: DraftDocument = {
      draftId: id,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    await applyIncomingDraftDocument(initial);
    expect(useLandingDraftStore.getState().drafts).toHaveLength(1);

    const delayed = applyIncomingDraftDocument({
      ...initial,
      revision: 2,
      portable: {
        ...initial.portable,
        blobHashes: [hash],
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "old host body" }],
            },
          ],
        },
      },
    });
    await vi.waitFor(() => {
      expect(readBlobStarted).toBe(true);
    });
    useLandingDraftStore.getState().deleteDraft(id);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    releaseReadBlob?.({ ok: false, reason: "missing" });
    await delayed;

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(landingDraftIsRetired(id)).toBe(true);
  });

  it("roots a locally-held image while the apply waits for a sibling blob (DRIVE RED)", async () => {
    // A document names two images. One is already in this partition - a LOCAL
    // hit, answered from the store, with nothing rooting it - and the other
    // needs a host round trip. Between the hit and the install there is no
    // root, so one ordinary sweep correctly calls the local one an orphan and
    // takes it; the apply then installs a document naming bytes that are gone,
    // and the local-hit path never re-writes them.
    const hostId = "host-prefetch-roots";
    const stream = controlledStream();
    const localBytes = new Uint8Array([4, 4, 2, 2]).fill(7);
    const imageWrite = startImageWrite();
    const localHash = await imageWrite.put(localBytes);
    imageWrite.end();
    // Not session-cached: that entry is a root of its own, and this is about
    // the bytes that have nothing holding them.
    releaseSession(localHash);
    const remoteHash = "ab".repeat(32);

    let releaseRemote: (() => void) | undefined;
    const remoteRead = new Promise<{
      readonly ok: false;
      readonly reason: "missing";
    }>((resolve) => {
      releaseRemote = () => resolve({ ok: false, reason: "missing" });
    });
    let remoteStarted = false;
    const client = withDraftTestRequestMethods({
      request: (method: string, _params: unknown) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.readBlob") {
          remoteStarted = true;
          return remoteRead;
        }
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    });
    acquireDraftMirrorSession({
      hostId,
      client: client as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const applying = applyIncomingDraftDocument({
      draftId: "draft-prefetch-roots",
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 1,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [localHash, remoteHash],
        closed: false,
      },
    });
    await vi.waitFor(() => {
      expect(remoteStarted).toBe(true);
    });

    // One ordinary sweep, mid-apply. Nothing else references the local hash.
    markLandingEditorMounted();
    markLandingDraftsReady();
    await reconcile();

    // Compared as plain numbers: a value round-tripped through the fake
    // IndexedDB is a typed array from another realm, which `toEqual` refuses
    // even when every byte matches.
    expect(Array.from((await getImageBytes(localHash)) ?? [])).toEqual([
      7, 7, 7, 7,
    ]);
    releaseRemote?.();
    await applying;
    expect(Array.from((await getImageBytes(localHash)) ?? [])).toEqual([
      7, 7, 7, 7,
    ]);
  });

  it("gives each overlapping apply its own hold, so an older one's finally cannot release a newer one's local hit (DRIVE RED)", async () => {
    // The sibling test above roots a local hit for the length of ONE apply.
    // This is what that hold was keyed by. `applySeq` advances only on a
    // landing apply, so two chat-composer revisions of the same draft read
    // concurrently under one holder id - and the first to finish released
    // the second's hashes along with its own. The second's hash is a LOCAL
    // hit, so no request was ever made for it and nothing re-writes it: the
    // apply installs a document naming bytes a sweep has already taken.
    const hostId = "host-prefetch-holder";
    const draftId = "draft-shared-holder";
    const stream = controlledStream();
    const missingX = "cd".repeat(32);
    const missingY = "ef".repeat(32);
    const localBytes = new Uint8Array(4).fill(9);
    const imageWrite = startImageWrite();
    const localHash = await imageWrite.put(localBytes);
    imageWrite.end();
    // Not session-cached: that entry is a root of its own, and this is about
    // bytes with nothing but the prefetch hold behind them.
    releaseSession(localHash);

    const gate = (): {
      readonly wait: Promise<{
        readonly ok: false;
        readonly reason: "missing";
      }>;
      readonly open: () => void;
      readonly started: { value: boolean };
    } => {
      const started = { value: false };
      let open: (() => void) | undefined;
      const wait = new Promise<{
        readonly ok: false;
        readonly reason: "missing";
      }>((resolve) => {
        open = () => resolve({ ok: false, reason: "missing" });
      });
      return { wait, open: () => open?.(), started };
    };
    const x = gate();
    const y = gate();
    const client = withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.readBlob") {
          const { sha256 } = params as { readonly sha256: string };
          if (sha256 === missingX) {
            x.started.value = true;
            return x.wait;
          }
          if (sha256 === missingY) {
            y.started.value = true;
            return y.wait;
          }
          // A local hit must never be requested - that is the whole reason
          // nothing re-writes it.
          return Promise.reject(new Error(`unexpected readBlob ${sha256}`));
        }
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    });
    acquireDraftMirrorSession({
      hostId,
      client: client as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const composerDocument = (
      revision: number,
      blobHashes: readonly string[],
    ): Parameters<typeof applyIncomingDraftDocument>[0] => ({
      draftId,
      kind: "chat-composer",
      target: { epicId: "epic-1", chatId: "chat-1", blockId: null },
      revision,
      lastTouchedAt: revision,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [...blobHashes],
        closed: false,
      },
    });

    // Revision 1 waits on a hash only the host has.
    const applyingFirst = applyIncomingDraftDocument(
      composerDocument(1, [missingX]),
    );
    await vi.waitFor(() => {
      expect(x.started.value).toBe(true);
    });
    // Revision 2 arrives while it waits: a local hit, then its own host read.
    const applyingSecond = applyIncomingDraftDocument(
      composerDocument(2, [localHash, missingY]),
    );
    await vi.waitFor(() => {
      expect(y.started.value).toBe(true);
    });

    // Revision 1 finishes and runs its `finally`.
    x.open();
    await applyingFirst;

    // One ordinary sweep, with revision 2 still reading its sibling.
    markLandingEditorMounted();
    markLandingDraftsReady();
    await reconcile();

    // Compared as plain numbers: a value round-tripped through the fake
    // IndexedDB is a typed array from another realm, which `toEqual` refuses
    // even when every byte matches.
    expect(Array.from((await getImageBytes(localHash)) ?? [])).toEqual([
      9, 9, 9, 9,
    ]);
    y.open();
    await applyingSecond;
    expect(Array.from((await getImageBytes(localHash)) ?? [])).toEqual([
      9, 9, 9, 9,
    ]);

    // And the hold is a hold, not a pin. Both applies have finished and the
    // installed content names no image, so nothing roots this hash any more -
    // if a per-acquisition token leaked its holder, these bytes would now be
    // unreclaimable for the life of the renderer.
    await reconcile();
    expect(await getImageBytes(localHash)).toBeUndefined();
  });

  it("refuses an older composer revision whose blob read finished last (DRIVE RED)", async () => {
    // The landing store has kept a revision frontier for exactly this -
    // "image reads can finish out of order after subscribe-frame admission".
    // The composer store had none. The stream admits a frame against the
    // revision it holds and records the new one SYNCHRONOUSLY, then awaits
    // the blob prefetch, so two upserts for one row are both admitted; if
    // the older one's read is the slower, its continuation installs last and
    // the newer text is gone with nothing able to restore it.
    const hostId = "host-composer-order";
    const draftId = "draft-composer-order";
    const chatId = "chat-composer-order";
    const address = { epicId: "epic-order", chatId };
    const stream = controlledStream();
    const slowHash = "ab".repeat(32);

    let openSlow: (() => void) | undefined;
    let pendingReadBlob = new Promise<{
      readonly ok: false;
      readonly reason: "missing";
    }>((resolve) => {
      openSlow = () => resolve({ ok: false, reason: "missing" });
    });
    let slowStarted = false;
    const client = withDraftTestRequestMethods({
      request: (method: string) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.readBlob") {
          slowStarted = true;
          return pendingReadBlob;
        }
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    });
    acquireDraftMirrorSession({
      hostId,
      client: client as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const typed = (text: string) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const composerDocument = (
      revision: number,
      text: string,
      blobHashes: readonly string[],
    ): Parameters<typeof applyIncomingDraftDocument>[0] => ({
      draftId,
      kind: "chat-composer",
      target: { epicId: "epic-order", chatId, blockId: null },
      revision,
      lastTouchedAt: revision,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: typed(text),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [...blobHashes],
        closed: false,
      },
    });

    // Revision 1 is admitted first and waits on its image.
    const applyingOld = applyIncomingDraftDocument(
      composerDocument(1, "older", [slowHash]),
    );
    await vi.waitFor(() => {
      expect(slowStarted).toBe(true);
    });
    // Revision 2 carries no image, so it installs immediately.
    await applyIncomingDraftDocument(composerDocument(2, "newer", []));
    expect(readComposerDraftSnapshot(address).content).toEqual(typed("newer"));

    // Now revision 1's read finishes. It must not land.
    openSlow?.();
    await applyingOld;
    expect(readComposerDraftSnapshot(address).content).toEqual(typed("newer"));
    expect(readComposerDraftSnapshot(address).hostRevision).toBe(2);

    // The new-conversation modal is the third store on this path and had the
    // same gap. Same schedule, same row.
    const epicId = "epic-order-modal";
    const modalDraftId = "draft-modal-order";
    let openModalSlow: (() => void) | undefined;
    const modalSlowRead = new Promise<{
      readonly ok: false;
      readonly reason: "missing";
    }>((resolve) => {
      openModalSlow = () => resolve({ ok: false, reason: "missing" });
    });
    slowStarted = false;
    pendingReadBlob = modalSlowRead;
    const newChatDocument = (
      revision: number,
      text: string,
      blobHashes: readonly string[],
    ): Parameters<typeof applyIncomingDraftDocument>[0] => ({
      draftId: modalDraftId,
      kind: "new-chat",
      target: { epicId, chatId: null, blockId: null },
      revision,
      lastTouchedAt: revision,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: typed(text),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [...blobHashes],
        closed: false,
      },
    });
    const applyingOldModal = applyIncomingDraftDocument(
      newChatDocument(1, "older", [slowHash]),
    );
    await vi.waitFor(() => {
      expect(slowStarted).toBe(true);
    });
    await applyIncomingDraftDocument(newChatDocument(2, "newer", []));
    const patchOf = (): { content: unknown; hostRevision: number } => {
      const patch =
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
      if (patch === undefined) throw new Error("expected a modal patch");
      return { content: patch.content, hostRevision: patch.hostRevision };
    };
    expect(patchOf().content).toEqual(typed("newer"));
    openModalSlow?.();
    await applyingOldModal;
    expect(patchOf().content).toEqual(typed("newer"));
    expect(patchOf().hostRevision).toBe(2);
  });

  it("keeps the host revision frontier for direct host-document application", () => {
    const id = "landing-revision-frontier";
    const base = {
      draftId: id,
      kind: "landing" as const,
      target: { epicId: null, chatId: null, blockId: null },
      revision: 0,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-frontier",
      origin: "own" as const,
      adoption: { state: "adopted" as const, hostId: "host-frontier" },
      publication: {
        status: "unpublished" as const,
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat" as const,
        blobHashes: [],
        closed: false,
      },
    } satisfies DraftDocument;
    const row = (
      revision: number,
      text: string,
    ): Extract<DraftDocument, { readonly kind: "landing" }> => ({
      ...base,
      revision,
      portable: {
        ...base.portable,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
      },
    });

    const newest = row(13, "newest");
    const older = row(11, "older");
    const middle = row(12, "middle");
    applyLandingHostDocument(newest, newest.portable.content);
    applyLandingHostDocument(older, older.portable.content);
    applyLandingHostDocument(middle, middle.portable.content);

    const draft = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    expect(draft?.hostRevision).toBe(13);
    expect(draft?.content).toEqual(newest.portable.content);
  });

  it("fences a stale composer document on a draft whose owner only an ACK ever set (DRIVE RED)", async () => {
    // The most ordinary composer draft there is: typed locally, published,
    // ACKed - and never sent a host document. `composerDraftRememberSynced`
    // is the only thing that has ever moved its revision, and it records no
    // owner, so the row sits at `hostRevision > 0` with `ownerHostId: null`.
    // An owner-EQUALITY fence then reads `null !== hostId` and waves every
    // stale document straight through, on exactly the drafts users have.
    const hostId = "host-ack-owner";
    const chatId = "chat-ack-owner";
    const address = { epicId: "epic-ack-owner", chatId };
    const typed = (text: string) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    useComposerDraftStore.getState().setSnapshot(address, typed("local"), null);
    const draftId = readComposerDraftSnapshot(address).draftId;
    if (draftId === null) throw new Error("expected a minted draft id");
    // The ACK for the flush that published it. Nothing else touches the row,
    // so this is the only thing that has ever named a host.
    composerDraftRememberSynced(draftId, 3, Number.POSITIVE_INFINITY, {
      ownerHostId: hostId,
    });
    expect(readComposerDraftSnapshot(address).hostRevision).toBe(3);

    await applyIncomingDraftDocument({
      draftId,
      kind: "chat-composer",
      target: { epicId: "epic-ack-owner", chatId, blockId: null },
      revision: 2,
      lastTouchedAt: 2,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: typed("remote older"),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });

    expect(readComposerDraftSnapshot(address).content).toEqual(typed("local"));
    expect(readComposerDraftSnapshot(address).hostRevision).toBe(3);
  });

  it("does not let an older ACK lower the composer or new-chat frontier (DRIVE RED)", async () => {
    // `landingDraftRememberSynced` clamps with `Math.max`; these two stores
    // assigned the incoming revision outright. The frontier fence reads that
    // field, so anything lowering it re-opens the exact door the fence
    // closes: the next stale document is compared against the lowered number
    // and installs over newer text. The store cannot check the ordering of
    // what reaches it - the session's held revision is not monotonic across
    // a reconnect, where a stale `drafts.list` resets it below what is
    // already installed - so the invariant is enforced here, on the value
    // the fence actually reads, rather than at each caller.
    const hostId = "host-late-ack";
    const typed = (text: string) => ({
      type: "doc" as const,
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const composerDoc = (
      draftId: string,
      chatId: string,
      revision: number,
      text: string,
    ): Parameters<typeof applyIncomingDraftDocument>[0] => ({
      draftId,
      kind: "chat-composer",
      target: { epicId: "epic-late-ack", chatId, blockId: null },
      revision,
      lastTouchedAt: revision,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: typed(text),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });

    const chatId = "chat-late-ack";
    const address = { epicId: "epic-late-ack", chatId };
    const draftId = "draft-late-ack";
    await applyIncomingDraftDocument(composerDoc(draftId, chatId, 3, "newest"));
    expect(readComposerDraftSnapshot(address).hostRevision).toBe(3);
    // The in-flight write's ACK finally lands, naming its own older commit.
    composerDraftRememberSynced(draftId, 1, Number.POSITIVE_INFINITY, {
      ownerHostId: hostId,
    });
    await applyIncomingDraftDocument(
      composerDoc(draftId, chatId, 2, "remote older"),
    );
    expect(readComposerDraftSnapshot(address).content).toEqual(typed("newest"));
    expect(readComposerDraftSnapshot(address).hostRevision).toBe(3);

    // New-chat keeps its own copy of the same field, and the same ACK path
    // reaches it through the shared sink.
    const epicId = "epic-late-ack-modal";
    const modalDraftId = "draft-late-ack-modal";
    const newChatDoc = (
      revision: number,
      text: string,
    ): Parameters<typeof applyIncomingDraftDocument>[0] => ({
      draftId: modalDraftId,
      kind: "new-chat",
      target: { epicId, chatId: null, blockId: null },
      revision,
      lastTouchedAt: revision,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: typed(text),
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });
    await applyIncomingDraftDocument(newChatDoc(3, "newest"));
    newChatDraftRememberSynced(
      modalDraftId,
      1,
      Number.POSITIVE_INFINITY,
      undefined,
    );
    await applyIncomingDraftDocument(newChatDoc(2, "remote older"));
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    expect(patch?.content).toEqual(typed("newest"));
    expect(patch?.hostRevision).toBe(3);
  });

  it("takes a different host's ACK as a new revision line instead of clamping to the old owner's", () => {
    // The clamp must not outlive the numbering it belongs to. A landing draft
    // re-adopted to another host keeps its `hostRevision` (`adoptLandingDraft`
    // does not reset it) while the new host numbers from scratch, so clamping
    // the new owner's ACK against the old owner's high-water mark would refuse
    // the new owner's real documents indefinitely. Same-line clamping only.
    const id = "landing-owner-switch";
    const hostA = "host-a-owner-switch";
    const hostB = "host-b-owner-switch";
    const doc = (
      revision: number,
      ownerHostId: string,
      text: string,
    ): Extract<DraftDocument, { readonly kind: "landing" }> => ({
      draftId: id,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision,
      lastTouchedAt: revision,
      workspace: null,
      supersedes: null,
      ownerHostId,
      origin: "own",
      adoption: { state: "adopted", hostId: ownerHostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    });

    const onA = doc(5, hostA, "on host a");
    applyLandingHostDocument(onA, onA.portable.content);
    const afterA = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    expect(afterA?.hostRevision).toBe(5);
    expect(afterA?.ownerHostId).toBe(hostA);

    // Re-adopted, then published to B, whose numbering starts over.
    adoptLandingDraft(id, hostB);
    landingDraftRememberSynced(id, 1, Number.POSITIVE_INFINITY, {
      ownerHostId: hostB,
    });
    const afterAck = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    expect(afterAck?.hostRevision).toBe(1);
    expect(afterAck?.ownerHostId).toBe(hostB);

    // B's next document must land, not be refused by A's old high-water mark.
    const onB = doc(2, hostB, "on host b");
    expect(applyLandingHostDocument(onB, onB.portable.content)).toBe(true);
    const afterB = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    expect(afterB?.hostRevision).toBe(2);
    expect(afterB?.content).toEqual(onB.portable.content);

    // An acknowledgement that carries no document - a tombstone - knows no
    // owner. It must not overwrite the one already recorded, and with the
    // line unknown it clamps rather than assuming a fresh numbering.
    landingDraftRememberSynced(id, 1, Number.POSITIVE_INFINITY, {
      ownerHostId: null,
    });
    const afterUnknown = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === id);
    expect(afterUnknown?.ownerHostId).toBe(hostB);
    expect(afterUnknown?.hostRevision).toBe(2);
  });

  it("keeps the latest landing row when real subscribe applies finish images out of order", async () => {
    const hostId = "host-stream-frontier";
    const id = "stream-frontier";
    type MissingBlobResponse = {
      readonly ok: false;
      readonly reason: "missing";
    };
    const hashes = new Map<
      string,
      { readonly resolve: (response: MissingBlobResponse) => void }
    >();
    const readBlobStarted = new Set<string>();
    const readBlob = (hash: string): Promise<MissingBlobResponse> => {
      let resolve: (response: MissingBlobResponse) => void = () => undefined;
      const promise = new Promise<MissingBlobResponse>((nextResolve) => {
        resolve = nextResolve;
      });
      hashes.set(hash, { resolve });
      readBlobStarted.add(hash);
      return promise;
    };
    const stream = controlledStream();
    const client = withDraftTestRequestMethods({
      request: (method: string, params: unknown) => {
        if (method === "drafts.list") {
          return Promise.resolve({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
            scopeId: null,
          });
        }
        if (method === "drafts.readBlob") {
          return readBlob((params as { readonly sha256: string }).sha256);
        }
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    });
    acquireDraftMirrorSession({
      hostId,
      client: client as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const base = {
      draftId: id,
      kind: "landing" as const,
      target: { epicId: null, chatId: null, blockId: null },
      revision: 0,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "own" as const,
      adoption: { state: "adopted" as const, hostId },
      publication: {
        status: "unpublished" as const,
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat" as const,
        blobHashes: [] as string[],
        closed: false,
      },
    } satisfies DraftDocument;
    const row = (
      revision: number,
      hash: string,
      text: string,
    ): Extract<DraftDocument, { readonly kind: "landing" }> => ({
      ...base,
      revision,
      portable: {
        ...base.portable,
        blobHashes: [hash],
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
      },
    });
    const hash11 = "aa".repeat(32);
    const hash12 = "bb".repeat(32);
    const hash13 = "cc".repeat(32);
    const row11 = row(11, hash11, "older");
    const row12 = row(12, hash12, "middle");
    const row13 = row(13, hash13, "newest");

    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 11,
      draftId: id,
      revision: row11.revision,
      draft: row11,
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 12,
      draftId: id,
      revision: row12.revision,
      draft: row12,
    });
    stream.emit({
      kind: "upsert",
      hasBinaryPayload: false,
      storeSeq: 13,
      draftId: id,
      revision: row13.revision,
      draft: row13,
    });
    await vi.waitFor(() => {
      expect(readBlobStarted).toEqual(new Set([hash11, hash12, hash13]));
    });

    hashes.get(hash13)?.resolve({
      ok: false,
      reason: "missing",
    });
    hashes.get(hash11)?.resolve({
      ok: false,
      reason: "missing",
    });
    hashes.get(hash12)?.resolve({
      ok: false,
      reason: "missing",
    });
    // Let all three detached frame handlers consume their delayed reads and
    // complete their landing-store attempts before checking the frontier.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await vi.waitFor(() => {
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      expect(draft?.hostRevision).toBe(13);
      expect(draft?.content).toEqual(row13.portable.content);
    });
  });

  describe("cloud ingest ordering: same-revision heads fenced by the ingest sequence token", () => {
    type MissingBlobResponse = {
      readonly ok: false;
      readonly reason: "missing";
    };

    function mountIngestOrderingHost(hostId: string): {
      readonly pending: Map<
        string,
        { readonly resolve: (response: MissingBlobResponse) => void }
      >;
    } {
      const pending = new Map<
        string,
        { readonly resolve: (response: MissingBlobResponse) => void }
      >();
      const readBlob = (hash: string): Promise<MissingBlobResponse> => {
        let resolve: (response: MissingBlobResponse) => void = () => undefined;
        const promise = new Promise<MissingBlobResponse>((nextResolve) => {
          resolve = nextResolve;
        });
        pending.set(hash, { resolve });
        return promise;
      };
      const client = withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.readBlob") {
            return readBlob((params as { readonly sha256: string }).sha256);
          }
          return Promise.reject(new Error(`unexpected ${method}`));
        },
      });
      acquireDraftMirrorSession({
        hostId,
        client: client as never,
        streamClient: fakeDraftStreamClient(),
        timing: undefined,
      });
      return { pending };
    }

    function landingHeadWith(input: {
      readonly hostId: string;
      readonly draftId: string;
      readonly hash: string;
      readonly text: string;
    }): Extract<DraftDocument, { readonly kind: "landing" }> {
      return {
        draftId: input.draftId,
        kind: "landing",
        target: { epicId: null, chatId: null, blockId: null },
        revision: 0,
        lastTouchedAt: 1,
        workspace: null,
        supersedes: null,
        ownerHostId: input.hostId,
        origin: "own",
        adoption: { state: "adopted", hostId: input.hostId },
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
                content: [{ type: "text", text: input.text }],
              },
            ],
          },
          selection: null,
          runSettings: null,
          composerMode: "chat",
          blobHashes: [input.hash],
          closed: false,
        },
      };
    }

    it("drops an older landing head whose blob read resolves after a newer apply of the same row", async () => {
      const hostId = "host-ingest-ordering-newer-first";
      const id = "ingest-ordering-newer-first";
      const { pending } = mountIngestOrderingHost(hostId);
      const hashOld = "11".repeat(32);
      const hashNew = "22".repeat(32);
      const older = landingHeadWith({
        hostId,
        draftId: id,
        hash: hashOld,
        text: "old",
      });
      const newer = landingHeadWith({
        hostId,
        draftId: id,
        hash: hashNew,
        text: "new",
      });

      const applyOlder = applyIncomingDraftDocument(older);
      const applyNewer = applyIncomingDraftDocument(newer);

      await vi.waitFor(() => {
        expect(pending.has(hashOld)).toBe(true);
        expect(pending.has(hashNew)).toBe(true);
      });

      // The newer apply's blob read resolves and is awaited first; the older
      // apply's resolves after. Both heads carry revision 0 (a cloud head),
      // so revision alone cannot fence the older one out - only the ingest
      // sequence token reserved at apply-start can.
      pending.get(hashNew)?.resolve({ ok: false, reason: "missing" });
      await applyNewer;
      pending.get(hashOld)?.resolve({ ok: false, reason: "missing" });
      await applyOlder;

      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      expect(draft?.content).toEqual(newer.portable.content);
    });

    it("contrast: resolving the blob reads in apply order also lands on the newer content", async () => {
      const hostId = "host-ingest-ordering-natural-order";
      const id = "ingest-ordering-natural-order";
      const { pending } = mountIngestOrderingHost(hostId);
      const hashOld = "33".repeat(32);
      const hashNew = "44".repeat(32);
      const older = landingHeadWith({
        hostId,
        draftId: id,
        hash: hashOld,
        text: "old",
      });
      const newer = landingHeadWith({
        hostId,
        draftId: id,
        hash: hashNew,
        text: "new",
      });

      const applyOlder = applyIncomingDraftDocument(older);
      const applyNewer = applyIncomingDraftDocument(newer);

      await vi.waitFor(() => {
        expect(pending.has(hashOld)).toBe(true);
        expect(pending.has(hashNew)).toBe(true);
      });

      pending.get(hashOld)?.resolve({ ok: false, reason: "missing" });
      await applyOlder;
      pending.get(hashNew)?.resolve({ ok: false, reason: "missing" });
      await applyNewer;

      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      expect(draft?.content).toEqual(newer.portable.content);
    });
  });

  it("removes a dirty row on an external retirement event without losing the owner delete retry", () => {
    const hostId = "host-window-owner";
    const id = useLandingDraftStore.getState().createDraft(null);
    const key = scopedPersistKey(
      STORE_KEYS.landingDraftRetirement,
      encodeURIComponent(id),
    );
    adoptLandingDraft(id, hostId);
    useLandingDraftStore.getState().setDraftContent(
      id,
      {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "dirty" }] },
        ],
      },
      null,
    );
    expect(landingDraftIsRetired(id)).toBe(false);

    const newValue = JSON.stringify({
      hostId,
      pendingDelete: true,
      ownerResolved: false,
    });
    window.localStorage.setItem(key, newValue);
    expect(landingDraftIsDirty(id)).toBe(false);
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(landingDraftIsRetired(id)).toBe(true);
    expect(
      pendingLandingDraftDeletesForHost(hostId).map((entry) => entry.draftId),
    ).toEqual([id]);
  });

  it("consumes an unknown-owner retirement when its first owner document arrives", async () => {
    const hostId = "host-recovered-owner";
    const id = "unknown-owner-retirement";
    const deletes: string[] = [];
    retireLandingDraft(id, null);
    expect(pendingLandingDraftDeletesForHost(hostId)).toEqual([]);

    const stream = controlledStream();
    acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.list") {
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
            });
          }
          if (method === "drafts.delete") {
            deletes.push((params as { readonly draftId: string }).draftId);
            return Promise.resolve({ deleted: true });
          }
          return Promise.reject(new Error(`unexpected ${method}`));
        },
      }) as never,
      streamClient: stream.client,
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(stream.started.value).toBe(true);
    });

    const incoming: DraftDocument = {
      draftId: id,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 4,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: hostId,
      origin: "replica",
      adoption: { state: "adopted", hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: EMPTY_LANDING_DRAFT_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };
    await applyIncomingDraftDocument(incoming);

    await vi.waitFor(() => {
      expect(deletes).toEqual([id]);
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(landingDraftIsRetired(id)).toBe(true);
    await vi.waitFor(() => {
      expect(pendingLandingDraftDeletesForHost(hostId)).toEqual([]);
    });
  });

  it("keeps a landing retirement receipt after cloud ingest and host-delete ACK", async () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    adoptLandingDraft(id, "host-a");
    useLandingDraftStore.getState().deleteDraft(id);
    expect(landingDraftIsRetired(id)).toBe(true);

    const summary: CloudChatSummary = {
      identity: {
        taskId: "scp_TESTDRAFTSSCOPEID000001",
        chatId: id,
        ownerUserId: "user-1",
      },
      ownerHostId: "host-b",
      createdAt: 1,
      visibility: "private",
      title: null,
      isTitleEditedByUser: false,
      parentChatId: null,
      isArchived: false,
      runSettingsSummary: null,
      metadataUpdatedAt: 1,
      headSha256: "ab".repeat(32),
      publishedAt: 1,
      throughRecordSeq: 1,
      isOwnedByViewer: true,
    };
    const document: DraftDocument = {
      draftId: id,
      kind: "landing",
      target: { epicId: null, chatId: null, blockId: null },
      revision: 0,
      lastTouchedAt: 2,
      workspace: null,
      supersedes: null,
      ownerHostId: "host-b",
      origin: "replica",
      adoption: { state: "adopted", hostId: "host-b" },
      publication: {
        status: "current",
        lastPublishedAt: 1,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "cloud body" }],
            },
          ],
        },
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    };

    // Ownership never moves: the cloud head names a different host (host-b)
    // than the receipt (host-a), but that does not retarget anything - the
    // receipt still names host-a, and the document (a different id's owner
    // entirely, from this device's perspective) is rejected outright since
    // the id is retired.
    await ingestCloudDraftSummary({
      hostId: "host-a",
      readIsCurrent: captureDraftMirrorApplyLifetime(),
      summary,
      document,
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(
      pendingLandingDraftDeletesForHost("host-a").map((entry) => entry.draftId),
    ).toEqual([id]);
    expect(pendingLandingDraftDeletesForHost("host-b")).toEqual([]);

    completeLandingDraftDelete(id);
    expect(landingDraftIsRetired(id)).toBe(true);
    expect(pendingLandingDraftDeletesForHost("host-a")).toEqual([]);
    await ingestCloudDraftSummary({
      hostId: "host-a",
      readIsCurrent: captureDraftMirrorApplyLifetime(),
      summary,
      document,
    });
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  it("retries a row-free landing retirement after host restart and retains its receipt", async () => {
    const hostId = "host-retry-row-free";
    const id = "row-free-retirement";
    const deletes: string[] = [];
    retireLandingDraft(id, hostId);
    expect(
      pendingLandingDraftDeletesForHost(hostId).map((entry) => entry.draftId),
    ).toEqual([id]);

    acquireDraftMirrorSession({
      hostId,
      client: withDraftTestRequestMethods({
        request: (method: string, params: unknown) => {
          if (method === "drafts.list") {
            return Promise.resolve({
              drafts: [],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
            });
          }
          if (method === "drafts.delete") {
            deletes.push((params as { readonly draftId: string }).draftId);
            return Promise.resolve({ deleted: true });
          }
          return Promise.reject(new Error(`unexpected ${method}`));
        },
      }) as never,
      streamClient: fakeDraftStreamClient(),
      timing: undefined,
    });
    await vi.waitFor(() => {
      expect(deletes).toEqual([id]);
    });
    expect(pendingLandingDraftDeletesForHost(hostId)).toEqual([]);
    expect(landingDraftIsRetired(id)).toBe(true);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);
  });

  describe("re-key: a host re-mint inherits the ancestor's open/active tab", () => {
    it("a subscribe delete of an open, active row followed by an upsert naming it as supersedes ends with the new row open and activated", async () => {
      const activateTabSpy = vi
        .spyOn(tabCommandCoordinator, "activateTab")
        .mockReturnValue(null);
      try {
        const hostId = "host-rekey";
        const oldId = "rekey-old";
        const newId = "rekey-new";
        const stream = controlledStream();
        acquireDraftMirrorSession({
          hostId,
          client: withDraftTestRequestMethods({
            request: (method: string) => {
              if (method === "drafts.list") {
                return Promise.resolve({
                  drafts: [],
                  tombstones: [],
                  snapshotSeq: 0,
                  scopeId: null,
                });
              }
              return Promise.reject(new Error(`unexpected ${method}`));
            },
          }) as never,
          streamClient: stream.client,
          timing: undefined,
        });
        await vi.waitFor(() => {
          expect(stream.started.value).toBe(true);
        });

        // A locally-known row for the ancestor id: open and active, as it
        // would be after this device created or ingested it earlier.
        useLandingDraftStore.setState({
          drafts: [
            {
              id: oldId,
              content: EMPTY_LANDING_DRAFT_CONTENT,
              selection: null,
              lastTouchedAt: 0,
              settings: null,
              workspace: emptyLandingDraftWorkspaceSnapshot(),
              ...freshLandingMirrorState(),
              adoption: { state: "adopted", hostId },
              origin: "own",
              ownerHostId: hostId,
            },
          ],
          activeDraftId: oldId,
        });

        stream.emit({
          kind: "delete",
          hasBinaryPayload: false,
          storeSeq: 1,
          draftId: oldId,
          revision: 1,
        });

        await vi.waitFor(() => {
          expect(
            useLandingDraftStore.getState().drafts.some((d) => d.id === oldId),
          ).toBe(false);
        });

        const newDocument: Extract<
          DraftDocument,
          { readonly kind: "landing" }
        > = {
          draftId: newId,
          kind: "landing",
          target: { epicId: null, chatId: null, blockId: null },
          revision: 1,
          lastTouchedAt: 2,
          workspace: null,
          supersedes: oldId,
          ownerHostId: hostId,
          origin: "own",
          adoption: { state: "adopted", hostId },
          publication: {
            status: "unpublished",
            lastPublishedAt: null,
            publishedRevision: null,
            halted: null,
          },
          portable: {
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            runSettings: null,
            composerMode: "chat",
            blobHashes: [],
            closed: false,
          },
        };
        stream.emit({
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 2,
          draftId: newId,
          revision: newDocument.revision,
          draft: newDocument,
        });

        await vi.waitFor(() => {
          const draft = useLandingDraftStore
            .getState()
            .drafts.find((d) => d.id === newId);
          expect(draft?.closed).toBe(false);
        });
        expect(activateTabSpy).toHaveBeenCalledWith({
          kind: "draft",
          draftId: newId,
          settings: null,
          create: false,
        });
      } finally {
        activateTabSpy.mockRestore();
      }
    });

    it("an upsert naming a closed or unknown ancestor id applies as a plain insert and does not activate", async () => {
      const activateTabSpy = vi
        .spyOn(tabCommandCoordinator, "activateTab")
        .mockReturnValue(null);
      try {
        const hostId = "host-rekey-plain";
        const newId = "rekey-plain-new";
        const stream = controlledStream();
        acquireDraftMirrorSession({
          hostId,
          client: withDraftTestRequestMethods({
            request: (method: string) => {
              if (method === "drafts.list") {
                return Promise.resolve({
                  drafts: [],
                  tombstones: [],
                  snapshotSeq: 0,
                  scopeId: null,
                });
              }
              return Promise.reject(new Error(`unexpected ${method}`));
            },
          }) as never,
          streamClient: stream.client,
          timing: undefined,
        });
        await vi.waitFor(() => {
          expect(stream.started.value).toBe(true);
        });

        const document: Extract<DraftDocument, { readonly kind: "landing" }> = {
          draftId: newId,
          kind: "landing",
          target: { epicId: null, chatId: null, blockId: null },
          revision: 1,
          lastTouchedAt: 1,
          workspace: null,
          supersedes: "never-seen-ancestor",
          ownerHostId: hostId,
          origin: "own",
          adoption: { state: "adopted", hostId },
          publication: {
            status: "unpublished",
            lastPublishedAt: null,
            publishedRevision: null,
            halted: null,
          },
          portable: {
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            runSettings: null,
            composerMode: "chat",
            blobHashes: [],
            closed: false,
          },
        };
        stream.emit({
          kind: "upsert",
          hasBinaryPayload: false,
          storeSeq: 1,
          draftId: newId,
          revision: document.revision,
          draft: document,
        });

        await vi.waitFor(() => {
          expect(
            useLandingDraftStore.getState().drafts.some((d) => d.id === newId),
          ).toBe(true);
        });
        expect(activateTabSpy).not.toHaveBeenCalled();
      } finally {
        activateTabSpy.mockRestore();
      }
    });
  });

  describe("re-key moves the mobile app's resume draft onto the successor", () => {
    const hostId = "host-landing-ultracode";

    beforeEach(() => {
      setMobileApp(true);
    });

    afterEach(() => {
      setMobileApp(false);
      useLandingDraftStore.setState({ resumeDraftId: null });
    });

    function openAncestorAsResume(id: string): void {
      useLandingDraftStore.setState({
        drafts: [
          {
            id,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: 0,
            settings: null,
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted", hostId },
            origin: "own",
            ownerHostId: hostId,
          },
        ],
        activeDraftId: id,
        resumeDraftId: id,
      });
    }

    async function openSession(): Promise<ControlledStream> {
      return openSessionWithRows([]);
    }

    async function openSessionWithRows(
      rows: readonly Extract<DraftDocument, { readonly kind: "landing" }>[],
    ): Promise<ControlledStream> {
      const stream = controlledStream();
      acquireDraftMirrorSession({
        hostId,
        client: withDraftTestRequestMethods({
          request: (method: string) =>
            method === "drafts.list"
              ? Promise.resolve({
                  drafts: rows,
                  tombstones: [],
                  snapshotSeq: 0,
                  scopeId: null,
                })
              : Promise.reject(new Error(`unexpected ${method}`)),
        }) as never,
        streamClient: stream.client,
        timing: undefined,
      });
      await vi.waitFor(() => {
        expect(stream.started.value).toBe(true);
      });
      return stream;
    }

    function emitUpsert(
      stream: ControlledStream,
      storeSeq: number,
      document: DraftDocument,
    ): void {
      stream.emit({
        kind: "upsert",
        hasBinaryPayload: false,
        storeSeq,
        draftId: document.draftId,
        revision: document.revision,
        draft: document,
      });
    }

    function emitDelete(
      stream: ControlledStream,
      storeSeq: number,
      draftId: string,
    ): void {
      stream.emit({
        kind: "delete",
        hasBinaryPayload: false,
        storeSeq,
        draftId,
        revision: 1,
      });
    }

    it("follows a successor that arrives while the ancestor row is still present", async () => {
      try {
        __resetTabSyncCoordinatorForTesting();
        installTabSyncCoordinator({ readyPromise: Promise.resolve() });
        await Promise.resolve();
        openAncestorAsResume("resume-old");
        const stream = await openSessionWithRows([
          frozenLandingHostDocument("resume-old", 1, null),
        ]);
        tabCommandCoordinator.activateTab({
          kind: "draft",
          draftId: "resume-old",
          settings: null,
          create: true,
        });
        await vi.waitFor(() => {
          expect(
            useTabsStore
              .getState()
              .stripOrder.some(
                (ref) => ref.kind === "draft" && ref.id === "resume-old",
              ),
          ).toBe(true);
        });

        emitUpsert(stream, 1, {
          ...frozenLandingHostDocument("resume-new", 1, null),
          supersedes: "resume-old",
        });
        emitDelete(stream, 2, "resume-old");

        await vi.waitFor(() => {
          expect(
            useLandingDraftStore.getState().drafts.map((d) => d.id),
          ).toEqual(["resume-new"]);
        });
        expect(resumableLandingDraftId()).toBe("resume-new");
        expect(useTabsStore.getState().stripOrder.map(({ id }) => id)).toEqual([
          "resume-new",
        ]);
      } finally {
        __resetTabSyncCoordinatorForTesting();
        useTabsStore.setState(useTabsStore.getInitialState(), true);
      }
    });

    it("follows a successor whose ancestor's delete arrived first", async () => {
      const activateTabSpy = vi
        .spyOn(tabCommandCoordinator, "activateTab")
        .mockReturnValue(null);
      try {
        openAncestorAsResume("resume-old");
        const stream = await openSessionWithRows([
          frozenLandingHostDocument("resume-old", 1, null),
        ]);
        await vi.waitFor(() => {
          expect(
            useLandingDraftStore
              .getState()
              .drafts.find((draft) => draft.id === "resume-old")?.hostRevision,
          ).toBe(1);
        });

        stream.emit({
          kind: "delete",
          hasBinaryPayload: false,
          storeSeq: 1,
          draftId: "resume-old",
          revision: 2,
        });
        await vi.waitFor(() => {
          expect(useLandingDraftStore.getState().drafts).toEqual([]);
        });
        emitUpsert(stream, 2, {
          ...frozenLandingHostDocument("resume-new", 1, null),
          supersedes: "resume-old",
        });

        await vi.waitFor(() => {
          expect(resumableLandingDraftId()).toBe("resume-new");
        });
      } finally {
        activateTabSpy.mockRestore();
      }
    });

    it("keeps the resume draft when the successor supersedes some other draft", async () => {
      const activateTabSpy = vi
        .spyOn(tabCommandCoordinator, "activateTab")
        .mockReturnValue(null);
      try {
        openAncestorAsResume("resume-old");
        const stream = await openSession();

        emitUpsert(stream, 1, {
          ...frozenLandingHostDocument("unrelated-new", 1, null),
          supersedes: "unrelated-old",
        });

        await vi.waitFor(() => {
          expect(
            useLandingDraftStore
              .getState()
              .drafts.some((d) => d.id === "unrelated-new"),
          ).toBe(true);
        });
        expect(useLandingDraftStore.getState().resumeDraftId).toBe(
          "resume-old",
        );
      } finally {
        activateTabSpy.mockRestore();
      }
    });
  });

  describe("re-key (fixup D): an upsert naming supersedes before the ancestor's delete frame", () => {
    function layoutOf(): PersistedTabStripLayout {
      const state = useTabsStore.getState();
      return {
        version: 2,
        items: state.items,
        activeItemId: state.activeItemId,
        systemTabs: state.systemTabs,
      };
    }

    beforeEach(async () => {
      useTabsStore.setState({
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
        activationHistory: [],
        stripOrder: [],
      });
      __resetTabSyncCoordinatorForTesting();
      installTabSyncCoordinator({ readyPromise: Promise.resolve() });
      await Promise.resolve();
      await Promise.resolve();
    });

    afterEach(() => {
      useTabsStore.setState({
        version: 2,
        items: [],
        activeItemId: null,
        systemTabs: { history: null, settings: null },
        activationHistory: [],
        stripOrder: [],
      });
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      __resetTabSyncCoordinatorForTesting();
    });

    it("re-keys the strip item onto the successor at the same position, keeps it open and active, retires the ancestor, and the trailing delete is a no-op", async () => {
      const hostId = "host-rekey-inplace";
      const oldId = "rekey-inplace-old";
      const newId = "rekey-inplace-new";
      const siblingId = "rekey-inplace-sibling";

      // A task tab and the draft tab side by side, so the re-keyed item's
      // position is observable: the task first, then the ancestor - and the
      // ancestor is the one left active.
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(siblingId, "rekey-inplace-epic", "Task");
      tabCommandCoordinator.activateTab({
        kind: "draft",
        draftId: oldId,
        settings: null,
        create: true,
      });

      const siblingRef: TabRef = { kind: "epic", id: siblingId };
      const oldRef: TabRef = { kind: "draft", id: oldId };
      expect(flattenLayoutRefs(layoutOf()).map(tabRefKey)).toEqual(
        [siblingRef, oldRef].map(tabRefKey),
      );
      expect(useLandingDraftStore.getState().activeDraftId).toBe(oldId);

      const stream = controlledStream();
      acquireDraftMirrorSession({
        hostId,
        client: withDraftTestRequestMethods({
          request: (method: string) => {
            if (method === "drafts.list") {
              return Promise.resolve({
                drafts: [],
                tombstones: [],
                snapshotSeq: 0,
                scopeId: null,
              });
            }
            return Promise.reject(new Error(`unexpected ${method}`));
          },
        }) as never,
        streamClient: stream.client,
        timing: undefined,
      });
      await vi.waitFor(() => {
        expect(stream.started.value).toBe(true);
      });

      const newDocument: Extract<DraftDocument, { readonly kind: "landing" }> =
        {
          draftId: newId,
          kind: "landing",
          target: { epicId: null, chatId: null, blockId: null },
          revision: 1,
          lastTouchedAt: 2,
          workspace: null,
          supersedes: oldId,
          ownerHostId: hostId,
          origin: "own",
          adoption: { state: "adopted", hostId },
          publication: {
            status: "unpublished",
            lastPublishedAt: null,
            publishedRevision: null,
            halted: null,
          },
          portable: {
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            runSettings: null,
            composerMode: "chat",
            blobHashes: [],
            closed: false,
          },
        };
      // The new order: the upsert naming `supersedes` arrives BEFORE the
      // ancestor's delete frame, so the ancestor is still open here and the
      // in-place re-key path runs instead of the old inherit-on-delete path.
      stream.emit({
        kind: "upsert",
        hasBinaryPayload: false,
        storeSeq: 1,
        draftId: newId,
        revision: newDocument.revision,
        draft: newDocument,
      });

      await vi.waitFor(() => {
        expect(
          useLandingDraftStore.getState().drafts.some((d) => d.id === newId),
        ).toBe(true);
      });

      const newRef: TabRef = { kind: "draft", id: newId };
      expect(flattenLayoutRefs(layoutOf()).map(tabRefKey)).toEqual(
        [siblingRef, newRef].map(tabRefKey),
      );
      expect(
        useLandingDraftStore.getState().drafts.some((d) => d.id === oldId),
      ).toBe(false);
      expect(landingDraftIsRetired(oldId)).toBe(true);
      const newDraftRow = useLandingDraftStore
        .getState()
        .drafts.find((d) => d.id === newId);
      expect(newDraftRow?.closed).toBe(false);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(newId);

      // The trailing delete frame for the now-retired ancestor changes
      // nothing: no throw, and the layout stays exactly as re-keyed.
      stream.emit({
        kind: "delete",
        hasBinaryPayload: false,
        storeSeq: 2,
        draftId: oldId,
        revision: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(flattenLayoutRefs(layoutOf()).map(tabRefKey)).toEqual(
        [siblingRef, newRef].map(tabRefKey),
      );
      expect(
        useLandingDraftStore.getState().drafts.some((d) => d.id === newId),
      ).toBe(true);
    });

    it("re-keys the ancestor in place when plain rows and its successor share an apply turn", async () => {
      const hostId = "host-rekey-batched";
      const oldId = "rekey-batched-old";
      const newId = "rekey-batched-new";
      const siblingId = "rekey-batched-sibling";
      useEpicCanvasStore
        .getState()
        .openEpicTabWithId(siblingId, "rekey-batched-epic", "Task");
      tabCommandCoordinator.activateTab({
        kind: "draft",
        draftId: oldId,
        settings: null,
        create: true,
      });
      const siblingRef: TabRef = { kind: "epic", id: siblingId };
      const successorRef: TabRef = { kind: "draft", id: newId };
      const plainId = "batch-plain-row";
      const plain = {
        ...frozenLandingHostDocument(plainId, 1, null),
        ownerHostId: hostId,
        adoption: { state: "adopted" as const, hostId },
        portable: {
          ...frozenLandingHostDocument("plain", 1, null).portable,
          closed: true,
        },
      };
      const successor = {
        ...frozenLandingHostDocument(newId, 1, null),
        supersedes: oldId,
        ownerHostId: hostId,
        adoption: { state: "adopted" as const, hostId },
      };
      await listDraftsOnHost([plain, successor], [], hostId);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(newId);
      expect(flattenLayoutRefs(layoutOf()).map(tabRefKey)).toEqual(
        [siblingRef, successorRef].map(tabRefKey),
      );
      expect(
        useLandingDraftStore.getState().drafts.some(({ id }) => id === oldId),
      ).toBe(false);
    });
  });

  describe("routeLocalDelete: retract receipt lifecycle on a foreign row", () => {
    const PLACEMENT = "host-placement-retract";

    it("deleting a foreign row records a retract receipt on the placement host and completes it on the host's answer", async () => {
      type RetractResponse = { readonly retracted: boolean };
      const retracts: string[] = [];
      let resolveRetract: (response: RetractResponse) => void = () => undefined;
      const retract = (draftId: string): Promise<RetractResponse> => {
        retracts.push(draftId);
        return new Promise<RetractResponse>((nextResolve) => {
          resolveRetract = nextResolve;
        });
      };
      acquireDraftMirrorSession({
        hostId: PLACEMENT,
        client: withDraftTestRequestMethods({
          request: (method: string, params: unknown) => {
            if (method === "drafts.list") {
              return Promise.resolve({
                drafts: [],
                tombstones: [],
                snapshotSeq: 0,
                scopeId: null,
              });
            }
            if (method === "drafts.retract") {
              return retract((params as { draftId: string }).draftId);
            }
            return Promise.reject(new Error(`unexpected ${String(method)}`));
          },
        }) as never,
        streamClient: fakeDraftStreamClient(),
        timing: { debounceMs: 0, maxWaitMs: 0 },
      });
      bindLandingAdoptionHost(PLACEMENT);

      const id = "placement-retract-receipt";
      useLandingDraftStore.setState({
        drafts: [
          {
            id,
            content: EMPTY_LANDING_DRAFT_CONTENT,
            selection: null,
            lastTouchedAt: 0,
            settings: null,
            workspace: emptyLandingDraftWorkspaceSnapshot(),
            ...freshLandingMirrorState(),
            adoption: { state: "adopted" as const, hostId: "host-owner" },
            origin: "replica" as const,
            ownerHostId: "host-owner",
          },
        ],
        activeDraftId: null,
      });

      notifyDraftLocalDelete(id, null);

      await vi.waitFor(() => {
        expect(retracts).toEqual([id]);
      });
      expect(
        pendingLandingDraftDeletesForHost(PLACEMENT).find(
          (entry) => entry.draftId === id,
        ),
      ).toEqual({ draftId: id, retract: true });
      expect(pendingLandingDraftDeleteHostId(id)).toBe(PLACEMENT);
      expect(landingDraftIsRetired(id)).toBe(true);

      resolveRetract({ retracted: true });

      await vi.waitFor(() => {
        expect(pendingLandingDraftDeleteHostId(id)).toBeNull();
      });
      expect(landingDraftIsRetired(id)).toBe(true);
    });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDocument } from "@traycer/protocol/host";
import type {
  IStreamSession,
  ServerFrameHandler,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import type {
  LandingSendsRequest,
  LandingSendsResponse,
  LandingSendsView,
} from "@traycer-clients/shared/landing-send-operations";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import {
  landingDocument,
  OWNER_HOST_ID,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  settleLandingAppliesForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import type { TabRef } from "@/stores/tabs/types";
import { tabRefKey } from "@/stores/tabs/layout";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

const ACCOUNT = "refused-delete-account";
const HOST = OWNER_HOST_ID;
const OLD_ID = "refused-delete-old";

const EMPTY_VIEW: LandingSendsView = {
  coverage: "complete",
  retiredDraftIds: [],
  deliveryRevision: 0,
  deliveries: [],
};

interface ControlledStream {
  readonly client: never;
  readonly started: Promise<void>;
  readonly emit: (frame: Parameters<ServerFrameHandler>[0]) => void;
}

function controlledStream(): ControlledStream {
  const started = Promise.withResolvers<void>();
  let onFrame: ServerFrameHandler | null = null;
  const session: IStreamSession = {
    sendClientFrame: () => undefined,
    onServerFrame: (handler) => {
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
        started.resolve();
        return session;
      },
    } as never,
    started: started.promise,
    emit: (frame) => onFrame?.(frame, null),
  };
}

function bindAccount(): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: ACCOUNT, userName: ACCOUNT, email: "" },
    contextMetadata: { userId: ACCOUNT, username: ACCOUNT },
  });
}

function stripRefs(): readonly TabRef[] {
  return useTabsStore.getState().stripOrder;
}

function stripKeys(): string[] {
  return stripRefs().map(tabRefKey);
}

function selectedRefKey(): string | null {
  const state = useTabsStore.getState();
  if (state.activeItemId === null) return null;
  const active = state.items.find(({ id }) => id === state.activeItemId);
  if (active === undefined) return null;
  if (active.kind === "tab") return tabRefKey(active.ref);
  const side = active[active.focusedSide];
  return side.kind === "tab" ? tabRefKey(side.ref) : null;
}

function activeDraftId(): string | null {
  return useLandingDraftStore.getState().activeDraftId;
}

function openDraft(id: string, text: string): void {
  const store = useLandingDraftStore.getState();
  if (!store.drafts.some((draft) => draft.id === id)) {
    store.createDraftWithId(id, null);
    useLandingDraftStore.getState().setDraftContent(id, typed(text), null);
  }
  useLandingDraftStore.getState().openDraft(id);
  tabCommandCoordinator.activateTab({
    kind: "draft",
    draftId: id,
    settings: null,
    create: true,
  });
}

function openTask(id: string): TabRef {
  useEpicCanvasStore.getState().openEpicTabWithId(id, `epic-${id}`, "Task");
  return { kind: "epic", id };
}

function select(ref: TabRef): void {
  const activation = tabCommandCoordinator.activateTab({ kind: "ref", ref });
  if (activation === null)
    throw new Error(`could not select ${tabRefKey(ref)}`);
}

function refuseOneLandingDelete(): void {
  const call = (request: LandingSendsRequest): LandingSendsResponse => {
    switch (request.kind) {
      case "retirement-view":
        return {
          kind: "retirement-view",
          snapshot: { revision: 0, retiredIds: [] },
          deliveries: EMPTY_VIEW,
        };
      case "list":
        return { kind: "listed", view: EMPTY_VIEW };
      case "retire-draft":
        if (request.draftId === OLD_ID && request.hostDeleted)
          return { kind: "unavailable", reason: "fixture refused the delete" };
        return { kind: "draft-retired", view: EMPTY_VIEW };
      case "check-draft":
        return { kind: "draft-checked", delivered: false };
      case "check-drafts":
        return { kind: "drafts-checked", allowedIds: request.draftIds };
      case "resolve-delete-target":
        return { kind: "delete-target-resolved", view: EMPTY_VIEW };
      default:
        return { kind: "unavailable", reason: "fixture" };
    }
  };
  installDesktopLandingSends({
    call,
    onChange: () => ({ dispose: () => undefined }),
    onRetirementsChange: () => ({ dispose: () => undefined }),
  });
}

async function loadOldDraft(): Promise<ControlledStream> {
  const stream = controlledStream();
  acquireDraftMirrorSession({
    hostId: HOST,
    client: withDraftTestRequestMethods({
      request: (method: string) =>
        method === "drafts.list"
          ? Promise.resolve({
              drafts: [landingDocument(OLD_ID, 1, "old draft text")],
              tombstones: [],
              snapshotSeq: 0,
              scopeId: null,
            })
          : Promise.reject(new Error(`unexpected ${method}`)),
    }) as never,
    streamClient: stream.client,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await stream.started;
  await settleLandingAppliesForTests();
  openDraft(OLD_ID, "old draft text");
  return stream;
}

function replacement(id: string): Extract<DraftDocument, { kind: "landing" }> {
  return { ...landingDocument(id, 2, `${id} text`), supersedes: OLD_ID };
}

function emitDelete(stream: ControlledStream): void {
  stream.emit({
    kind: "delete",
    hasBinaryPayload: false,
    storeSeq: 1,
    draftId: OLD_ID,
    revision: 2,
  });
}

function emitUpsert(
  stream: ControlledStream,
  draft: Extract<DraftDocument, { kind: "landing" }>,
  storeSeq: number,
): void {
  stream.emit({
    kind: "upsert",
    hasBinaryPayload: false,
    storeSeq,
    draftId: draft.draftId,
    revision: draft.revision,
    draft,
  });
}

function expectSelected(ref: TabRef | null): void {
  expect(selectedRefKey()).toBe(ref === null ? null : tabRefKey(ref));
}

beforeEach(() => {
  window.localStorage.clear();
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  bindAccount();
  __resetTabSyncCoordinatorForTesting();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
});

afterEach(() => {
  vi.useRealTimers();
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  __resetTabSyncCoordinatorForTesting();
});

describe("a refused landing draft deletion", () => {
  it.each([
    { label: "selected draft", withTask: false },
    { label: "background draft behind a task", withTask: true },
  ])(
    "uses the refused deletion place only once for a $label",
    async ({ withTask }) => {
      const stream = await loadOldDraft();
      vi.useFakeTimers();
      const task = withTask ? openTask("refused-delete-task") : null;
      if (task !== null) select(task);
      const selectedBefore = task ?? { kind: "draft", id: OLD_ID };
      const beforeRefs = stripRefs();
      const beforeKeys = stripKeys();
      refuseOneLandingDelete();

      emitDelete(stream);
      await vi.advanceTimersByTimeAsync(0);
      expect(stripKeys()).toEqual(beforeKeys);
      expectSelected(selectedBefore);
      expect(activeDraftId()).toBe(withTask ? null : OLD_ID);
      expect(
        useLandingDraftStore.getState().drafts.some(({ id }) => id === OLD_ID),
      ).toBe(true);

      const first = replacement("refused-delete-successor-one");
      emitUpsert(stream, first, 2);
      await vi.advanceTimersByTimeAsync(20);
      const firstRef: TabRef = { kind: "draft", id: first.draftId };
      const expectedRefs = beforeRefs.map((ref) =>
        ref.kind === "draft" && ref.id === OLD_ID ? firstRef : ref,
      );
      expect(stripKeys()).toEqual(expectedRefs.map(tabRefKey));
      expectSelected(task ?? firstRef);
      expect(activeDraftId()).toBe(withTask ? null : first.draftId);

      const second = replacement("refused-delete-successor-two");
      emitUpsert(stream, second, 3);
      await vi.advanceTimersByTimeAsync(20);
      expect(stripKeys()).toEqual(expectedRefs.map(tabRefKey));
      expectSelected(task ?? firstRef);
      expect(activeDraftId()).toBe(withTask ? null : first.draftId);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === second.draftId)?.content,
      ).toEqual(typed(`${second.draftId} text`));
    },
  );
});

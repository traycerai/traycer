import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";
import { withDraftTestRequestMethods } from "@/lib/drafts/__tests__/draft-test-request-methods";
import { landingDraftKey } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  landingDocument,
  listDraftsOnHost,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import {
  listDraftInventory,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import { portableComposerFromLocal } from "@/lib/drafts/draft-write-codec";
import {
  setDraftLocalDeleteListener,
  setDraftLocalEditListener,
  setDraftLocalFlushListener,
} from "@/lib/drafts/draft-local-edits";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  settleLandingAppliesForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { setMobileApp } from "@/lib/mobile-app";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  applyLandingDraftDesktopProjection,
  applyLandingHostDocument,
  collectLandingDirtyWrites,
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  isOpenLandingDraft,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";

const HOST_A = "host-this-device";
const HOST_B = "host-other-device";
const TEST_OWNER = "closed-draft-test-owner";
const LANDING_DRAFT_PERSIST_KEY = landingDraftKey(TEST_OWNER);
const A_HASH = "a".repeat(64);
const B_HASH = "b".repeat(64);

function text(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

function inline(node: JsonContent): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [node] }],
  };
}

const FILE_ONLY = inline({
  type: "fileAttachment",
  attrs: {
    id: "file-1",
    hash: A_HASH,
    fileName: "notes.txt",
    mediaType: "text/plain",
    size: 12,
  },
});

const MENTION_ONLY = inline({
  type: "mention",
  attrs: {
    contextType: "github_pull_request",
    id: "github-pr:acme/widgets#123",
    label: "#123",
    organizationLogin: "acme",
    repositoryName: "widgets",
    issueNumber: 123,
    url: "https://github.com/acme/widgets/pull/123",
  },
});

const ANNOTATION_IMAGE = inline({
  type: "imageAttachment",
  attrs: {
    id: "crop-1",
    fileName: "annotation-crop.png",
    mimeType: "image/png",
    size: 2048,
    hash: B_HASH,
  },
});

const PASTING_IMAGE = inline({
  type: "imageAttachment",
  attrs: {
    id: "paste-1",
    fileName: "pasted.png",
    mimeType: "image/png",
    size: 4,
    hash: null,
    b64content: "AAAA",
  },
});

function row(
  id: string,
  content: JsonContent,
  overrides: Partial<LandingDraftTab>,
): LandingDraftTab {
  return {
    id,
    content,
    selection: null,
    lastTouchedAt: 0,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    ...freshLandingMirrorState(),
    adoption: { state: "unadopted" },
    hostRevision: 0,
    generation: 0,
    syncedGeneration: 0,
    ownerHostId: null,
    origin: null,
    supersedes: null,
    publication: null,
    ...overrides,
  };
}

/** A clean mirror of this device's own host. */
const OWN = {
  origin: "own" as const,
  adoption: { state: "adopted" as const, hostId: HOST_A },
  ownerHostId: HOST_A,
  hostRevision: 1,
  generation: 1,
  syncedGeneration: 1,
};

/** A clean mirror synced from another device. */
const FOREIGN = {
  origin: "replica" as const,
  adoption: { state: "adopted" as const, hostId: HOST_B },
  ownerHostId: HOST_B,
  hostRevision: 1,
  generation: 1,
  syncedGeneration: 1,
};

function rowOf(id: string): LandingDraftTab | undefined {
  return useLandingDraftStore.getState().drafts.find((d) => d.id === id);
}

function openIds(): string[] {
  return useLandingDraftStore
    .getState()
    .drafts.filter(isOpenLandingDraft)
    .map(({ id }) => id);
}

function listedBeside(activeDraftId: string | null): DraftInventoryRow[] {
  return [
    ...listDraftInventory({
      scope: { surface: "landing", activeDraftId },
      filter: "current",
      landing: useLandingDraftStore.getState().drafts,
      composer: {},
      newChat: {},
      openChatDraftKeys: new Set(),
      liveSessionHostIds: new Set(),
    }),
  ];
}

const mirrorCalls = {
  edits: [] as string[],
  flushes: [] as string[],
  deletes: [] as string[],
};

function resetStores(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  window.localStorage.clear();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  draftRuntimeRegistry.resetForTesting();
}

beforeEach(() => {
  setMobileApp(true);
  resetStores();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: TEST_OWNER, userName: TEST_OWNER, email: "" },
    contextMetadata: { userId: TEST_OWNER, username: TEST_OWNER },
  });
  mirrorCalls.edits.length = 0;
  mirrorCalls.flushes.length = 0;
  mirrorCalls.deletes.length = 0;
  setDraftLocalEditListener((id) => mirrorCalls.edits.push(id));
  setDraftLocalFlushListener((id) => mirrorCalls.flushes.push(id));
  setDraftLocalDeleteListener((id) => mirrorCalls.deletes.push(id));
});

afterEach(() => {
  setMobileApp(false);
  setDraftLocalEditListener(null);
  setDraftLocalFlushListener(null);
  setDraftLocalDeleteListener(null);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  resetStores();
});

const ACTIVE = "up-active";

function upgradedRows(): LandingDraftTab[] {
  return [
    row("up-empty", EMPTY_LANDING_DRAFT_CONTENT, { ...OWN, lastTouchedAt: 1 }),
    row("up-text", text("Typed idea"), { ...OWN, lastTouchedAt: 2 }),
    row("up-file", FILE_ONLY, { ...OWN, lastTouchedAt: 3 }),
    row("up-mention", MENTION_ONLY, { ...OWN, lastTouchedAt: 4 }),
    row("up-annotation", ANNOTATION_IMAGE, { ...OWN, lastTouchedAt: 5 }),
    row("up-foreign", text("From the laptop"), {
      ...FOREIGN,
      lastTouchedAt: 6,
    }),
    row("up-foreign-empty", EMPTY_LANDING_DRAFT_CONTENT, {
      ...FOREIGN,
      lastTouchedAt: 7,
    }),
    row(ACTIVE, text("In front"), { ...OWN, lastTouchedAt: 8 }),
  ];
}

/** The payload an older build saved: every draft open, one body omitted. */
function saveUpgradePayload(): void {
  window.localStorage.setItem(
    LANDING_DRAFT_PERSIST_KEY,
    JSON.stringify({
      state: {
        drafts: upgradedRows(),
        omittedDrafts: [
          {
            id: "up-omitted",
            adoptionHostId: HOST_A,
            closed: false,
            closedOnThisDevice: false,
          },
        ],
        activeDraftId: ACTIVE,
        resumeDraftId: null,
      },
      version: useLandingDraftStore.persist.getOptions().version,
    }),
  );
}

/** A reload: the store starts empty and reads what was saved. */
async function rehydrate(): Promise<void> {
  const saved = window.localStorage.getItem(LANDING_DRAFT_PERSIST_KEY);
  if (saved === null) throw new Error("expected a saved store");
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  window.localStorage.setItem(LANDING_DRAFT_PERSIST_KEY, saved);
  await useLandingDraftStore.persist.rehydrate();
}

function expectOnlyActiveOpenWithEverythingElseFlagged(): void {
  expect(openIds()).toEqual([ACTIVE]);
  for (const original of upgradedRows()) {
    if (original.id === ACTIVE) continue;
    expect(rowOf(original.id)).toMatchObject({
      closed: false,
      closedOnThisDevice: true,
      content: original.content,
    });
  }
}

/** Every request a session sends, with the listing it was answered with. */
async function listOnHost(
  rows: readonly DraftDocument[],
  hostId: string,
): Promise<readonly string[]> {
  const subscribed = Promise.withResolvers<void>();
  const requests: string[] = [];
  acquireDraftMirrorSession({
    hostId,
    client: withDraftTestRequestMethods({
      request: (method: string, params: { readonly draftId?: string }) => {
        if (method === "drafts.list")
          return Promise.resolve({
            drafts: rows,
            tombstones: [],
            snapshotSeq: 1,
            scopeId: null,
          });
        requests.push(`${method}:${params.draftId ?? ""}`);
        return Promise.reject(new Error(`unexpected ${method}`));
      },
    }) as never,
    streamClient: signallingDraftStreamClient(() => subscribed.resolve()),
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await subscribed.promise;
  await settleLandingAppliesForTests();
  return requests;
}

describe("a store upgraded with many open drafts", () => {
  it("on the phone keeps one open here, flags every other draft with its content intact, lists them in the Drafts control and tells the mirror nothing", async () => {
    saveUpgradePayload();

    await rehydrate();

    expectOnlyActiveOpenWithEverythingElseFlagged();
    expect(
      useLandingDraftStore.getState().omittedDrafts.has("up-omitted"),
    ).toBe(true);
    expect(
      listedBeside(ACTIVE)
        .map(({ id }) => id)
        .sort(),
    ).toEqual([
      "up-annotation",
      "up-file",
      "up-foreign",
      "up-mention",
      "up-text",
    ]);
    for (const listed of listedBeside(ACTIVE)) {
      expect(listed.content).toEqual(rowOf(listed.id)?.content);
      expect(listed.open).toBe(false);
    }
    expect(mirrorCalls).toEqual({ edits: [], flushes: [], deletes: [] });
    expect(collectLandingDirtyWrites(HOST_A)).toEqual([]);
  });
});

describe("a draft closed on this device is never published", () => {
  it("stays flagged and sends nothing when the host lists it open", async () => {
    saveUpgradePayload();
    await rehydrate();
    const open = (id: string, content: string) => ({
      ...landingDocument(id, 1, content),
      ownerHostId: HOST_A,
      adoption: { state: "adopted" as const, hostId: HOST_A },
    });

    const writesFor = async (extra: number): Promise<number> => {
      resetDraftMirrorCoordinatorForTests();
      let writes = 0;
      const stop = useLandingDraftStore.subscribe(() => {
        writes += 1;
      });
      const requests = await listOnHost(
        [
          open(ACTIVE, "In front"),
          open("up-text", "Typed idea"),
          ...Array.from({ length: extra }, (_, index) =>
            open(`up-extra-${String(extra)}-${String(index)}`, "Another idea"),
          ),
        ],
        HOST_A,
      );
      stop();
      expect(requests).toEqual([]);
      return writes;
    };
    const few = await writesFor(2);
    const many = await writesFor(12);

    expect(openIds()).toEqual([ACTIVE]);
    expect(rowOf("up-text")).toMatchObject({
      closed: false,
      closedOnThisDevice: true,
    });
    // Each extra listed row costs at most one store write: nothing loops.
    expect(many - few).toBeLessThanOrEqual(10 * 2);
    expect(mirrorCalls.deletes).toEqual([]);
    expect(collectLandingDirtyWrites(HOST_A)).toEqual([]);
  });

  it("keeps its flag through a reload", async () => {
    saveUpgradePayload();
    await rehydrate();

    await rehydrate();

    expectOnlyActiveOpenWithEverythingElseFlagged();
  });

  it("carries no closedOnThisDevice into a payload", () => {
    const flagged = row("flagged", text("Kept for the chip"), {
      ...OWN,
      closedOnThisDevice: true,
    });

    const portable = portableComposerFromLocal({
      ...flagged,
      runSettings: null,
      closed: flagged.closed,
    });

    expect(JSON.stringify(portable)).not.toContain("closedOnThisDevice");
    expect(portable.closed).toBe(false);
  });
});

describe("what the rule meets while it runs", () => {
  it("keeps the newer text a host sends to a store rehydrated at an older revision", async () => {
    window.localStorage.setItem(
      LANDING_DRAFT_PERSIST_KEY,
      JSON.stringify({
        state: {
          drafts: [
            row("old-revision", text("Old text"), {
              ...OWN,
              hostRevision: 1,
              lastTouchedAt: 1,
            }),
            row("older-sibling", text("Another idea"), {
              ...OWN,
              lastTouchedAt: 0,
            }),
          ],
          omittedDrafts: [],
          activeDraftId: "old-revision",
          resumeDraftId: null,
        },
        version: useLandingDraftStore.persist.getOptions().version,
      }),
    );
    await rehydrate();

    applyLandingHostDocument(
      {
        ...landingDocument("old-revision", 5, "Newer text"),
        ownerHostId: HOST_A,
        adoption: { state: "adopted", hostId: HOST_A },
      },
      text("Newer text"),
    );

    expect(rowOf("old-revision")?.content).toEqual(text("Newer text"));
    expect(openIds()).toEqual(["old-revision"]);
    expect(rowOf("older-sibling")).toMatchObject({
      closedOnThisDevice: true,
      content: text("Another idea"),
    });
  });

  it("keeps what is being typed when a host tombstone arrives for another draft", async () => {
    saveUpgradePayload();
    await rehydrate();
    useLandingDraftStore
      .getState()
      .setDraftContent(ACTIVE, text("In front, typing"), null);

    await listDraftsOnHost([], ["up-text"], HOST_A);
    await settleLandingAppliesForTests();

    expect(openIds()).toEqual([ACTIVE]);
    expect(rowOf(ACTIVE)?.content).toEqual(text("In front, typing"));
  });

  it("leaves a draft with a pending pasted image open until the image settles, and keeps the image", () => {
    useLandingDraftStore.setState({
      drafts: [
        row("kept-in-front", text("In front"), { lastTouchedAt: 2 }),
        row("pasting", PASTING_IMAGE, { lastTouchedAt: 1 }),
      ],
      activeDraftId: "kept-in-front",
    });
    expect(openIds().sort()).toEqual(["kept-in-front", "pasting"]);

    useLandingDraftStore
      .getState()
      .setDraftContent("pasting", ANNOTATION_IMAGE, null);

    expect(openIds()).toEqual(["kept-in-front"]);
    expect(rowOf("pasting")).toMatchObject({
      closed: false,
      closedOnThisDevice: true,
      content: ANNOTATION_IMAGE,
    });
  });

  it("leaves two drafts open while a send is in flight and one when it ends, though the send failed", async () => {
    const store = useLandingDraftStore.getState();
    const sendingId = store.createDraft(null);
    store.setDraftContent(sendingId, text("Sending"), null);
    const runtime = draftRuntimeRegistry.attach(sendingId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    const attempt = runtime.startSubmission(
      {
        refKey: "draft:test",
        activeItemId: "tab:draft:test",
        focusedRefKey: "draft:test",
        layoutRevision: "test-layout",
      },
      null,
    );
    if (attempt === null) throw new Error("expected a send to start");

    const next = useLandingDraftStore.getState().createDraft(null);
    expect(openIds().sort()).toEqual([sendingId, next].sort());

    // A failed send ends without removing its draft.
    draftRuntimeRegistry.complete(attempt);

    await vi.waitFor(() => expect(openIds()).toEqual([next]));
    expect(rowOf(sendingId)).toMatchObject({
      closedOnThisDevice: true,
      content: text("Sending"),
    });
  });

  it("keeps independently open desktop drafts through two projections without writing in turn", () => {
    setMobileApp(false);
    const projected = (value: string) => ({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: value }] },
      ],
    });
    const sharedRows = [
      { id: "window-a-draft", lastTouchedAt: 1, typed: "Typed in window A" },
      { id: "window-b-draft", lastTouchedAt: 2, typed: "Typed in window B" },
    ];
    const project = (front: string) =>
      applyLandingDraftDesktopProjection({
        epicTabs: [],
        activeTabId: null,
        canvasByTabId: {},
        activeLandingDraftId: front,
        landingDrafts: sharedRows.map((draft) => ({
          id: draft.id,
          mirrorHostId: HOST_A,
          lastTouchedAt: draft.lastTouchedAt,
          content: projected(draft.typed),
          selection: null,
          settings: null,
          workspace: null,
          closed: false,
        })),
      });
    let writes = 0;
    const stop = useLandingDraftStore.subscribe(() => {
      writes += 1;
    });

    project("window-a-draft");
    expect(openIds()).toHaveLength(2);
    project("window-b-draft");
    expect(openIds()).toHaveLength(2);
    project("window-a-draft");
    expect(openIds()).toHaveLength(2);
    stop();

    expect(writes).toBeLessThanOrEqual(12);
    for (const draft of sharedRows) {
      expect(rowOf(draft.id)?.content).toEqual(text(draft.typed));
    }
  });
});

describe("a draft that owns a staged sandbox send", () => {
  const SURFACE = "landing:window-test";

  afterEach(() => {
    useStagedSandboxStore.setState({ bySurface: {} });
  });

  it("stays open while another draft opens, and is flagged on the next write once the stage no longer owns it", () => {
    const store = useLandingDraftStore.getState();
    const owner = store.createDraft(null);
    store.setDraftContent(owner, text("Waiting for a sandbox"), null);
    useStagedSandboxStore.getState().stage(SURFACE, STAGED_NEW_TARGET);
    useStagedSandboxStore
      .getState()
      .report(SURFACE, { sendTaken: true, ownerId: owner });

    const next = useLandingDraftStore.getState().createDraft(null);

    expect(openIds().sort()).toEqual([owner, next].sort());

    useStagedSandboxStore
      .getState()
      .report(SURFACE, { sendTaken: false, ownerId: null });
    useLandingDraftStore
      .getState()
      .setDraftContent(next, text("Next idea"), null);

    expect(openIds()).toEqual([next]);
    expect(rowOf(owner)).toMatchObject({
      closed: false,
      closedOnThisDevice: true,
      content: text("Waiting for a sandbox"),
    });
  });
});

describe("a draft typed in while another window closes it here", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the text in the stored draft and lists it in the Drafts control", async () => {
    const store = useLandingDraftStore.getState();
    const typingId = store.createDraft(null);
    const runtime = draftRuntimeRegistry.attach(typingId);
    if (runtime === null) throw new Error("expected the draft's runtime");
    runtime.setSnapshot(text("Typed in window B"), null);

    // Window A's draft arrives and takes the front: this one stays open until
    // its pending edit is written, then it is flagged.
    useLandingDraftStore.setState((state) => ({
      drafts: [
        ...state.drafts,
        row("window-a-draft", text("Window A"), { lastTouchedAt: 99 }),
      ],
      activeDraftId: "window-a-draft",
    }));
    expect(rowOf(typingId)?.closedOnThisDevice).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);

    expect(rowOf(typingId)).toMatchObject({
      closedOnThisDevice: true,
      content: text("Typed in window B"),
    });
    expect(listedBeside("window-a-draft")).toMatchObject([
      { id: typingId, preview: "Typed in window B", open: false },
    ]);
  });
});

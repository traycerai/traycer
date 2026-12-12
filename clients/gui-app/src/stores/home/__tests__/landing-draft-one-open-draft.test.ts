import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  landingDocument,
  listDraftsOnHost,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  listDraftInventory,
  type DraftInventoryRow,
} from "@/lib/drafts/draft-inventory";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { resetLandingDraftRetirementsForTests } from "@/lib/drafts/landing-draft-retirement";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import {
  adoptLandingDraft,
  emptyLandingDraftWorkspaceSnapshot,
  freshLandingMirrorState,
  isOpenLandingDraft,
  LANDING_DRAFT_PERSIST_KEY,
  resumableLandingDraftId,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { flattenLayoutRefs, tabRefKey } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";

function text(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

const FILE_ONLY: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "fileAttachment",
          attrs: {
            id: "file-1",
            fileName: "notes.txt",
            mimeType: "text/plain",
            size: 4,
            hash: "file-hash-1",
          },
        },
      ],
    },
  ],
};

const IMAGE_ONLY: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "imageAttachment",
          attrs: {
            id: "image-1",
            fileName: "shot.png",
            mimeType: "image/png",
            size: 1,
            hash: "image-hash-1",
          },
        },
      ],
    },
  ],
};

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

function rowOf(id: string): LandingDraftTab | undefined {
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === id);
}

function openDraftIds(): string[] {
  return useLandingDraftStore
    .getState()
    .drafts.filter(isOpenLandingDraft)
    .map(({ id }) => id);
}

function draftTabKeys(): string[] {
  const { items, activeItemId, systemTabs } = useTabsStore.getState();
  return flattenLayoutRefs({ version: 2, items, activeItemId, systemTabs })
    .filter((ref) => ref.kind === "draft")
    .map(tabRefKey);
}

/** The drafts the Drafts control lists beside `activeDraftId`. */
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

function pressNewTask(): void {
  tabCommandCoordinator.activateTab({
    kind: "draft",
    draftId: null,
    settings: null,
    create: true,
  });
}

function resetStores(): void {
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  window.localStorage.clear();
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  __resetTabSyncCoordinatorForTesting();
}

beforeEach(() => {
  resetStores();
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
});

afterEach(() => {
  resetStores();
});

describe("the device keeps one open draft tab", () => {
  it.each([
    { withText: false, title: "empty" },
    { withText: true, title: "with text" },
  ])(
    "pressing New task again lands on the same $title draft tab",
    ({ withText }) => {
      pressNewTask();
      const [draftId] = openDraftIds();
      if (withText) {
        useLandingDraftStore
          .getState()
          .setDraftContent(draftId, text("Unsent plan"), null);
      }

      pressNewTask();
      pressNewTask();

      expect(openDraftIds()).toEqual([draftId]);
      expect(draftTabKeys()).toEqual([
        tabRefKey({ kind: "draft", id: draftId }),
      ]);
      expect(useLandingDraftStore.getState().activeDraftId).toBe(draftId);
      expect(resumableLandingDraftId()).toBe(draftId);
      expect(useLandingDraftStore.getState().drafts).toHaveLength(1);
      if (withText)
        expect(rowOf(draftId)?.content).toEqual(text("Unsent plan"));
    },
  );

  it("picking a draft from the Drafts control loads it into the one draft tab and lists the draft that was there", () => {
    pressNewTask();
    const [current] = openDraftIds();
    useLandingDraftStore
      .getState()
      .setDraftContent(current, text("Alpha notes"), null);
    const closed = "closed-bravo";
    useLandingDraftStore.getState().installLandingDraft({
      id: closed,
      content: text("Bravo notes"),
      selection: null,
      lastTouchedAt: 5,
      settings: null,
      workspace: emptyLandingDraftWorkspaceSnapshot(),
      closed: true,
      returnedSandbox: null,
      namedHostId: null,
      durability: "saved",
    });
    expect(listedBeside(current).map(({ id }) => id)).toEqual([closed]);

    // What the control's row does: reopen the row, then activate its tab.
    useLandingDraftStore.getState().openDraft(closed);
    tabCommandCoordinator.activateTab({
      kind: "draft",
      draftId: closed,
      settings: null,
      create: false,
    });

    expect(openDraftIds()).toEqual([closed]);
    expect(draftTabKeys()).toEqual([tabRefKey({ kind: "draft", id: closed })]);
    expect(rowOf(closed)?.content).toEqual(text("Bravo notes"));
    expect(rowOf(current)).toMatchObject({
      closed: true,
      content: text("Alpha notes"),
    });
    expect(listedBeside(closed)).toMatchObject([
      { id: current, preview: "Alpha notes", open: false },
    ]);
  });
});

describe("a store upgraded with many open drafts", () => {
  const ACTIVE = "up-active";
  const HOST_B = "host-other-device";

  function upgradedRows(): LandingDraftTab[] {
    const foreign = {
      origin: "replica" as const,
      adoption: { state: "adopted" as const, hostId: HOST_B },
      ownerHostId: HOST_B,
      generation: 1,
      syncedGeneration: 1,
    };
    return [
      row("up-empty", EMPTY_LANDING_DRAFT_CONTENT, { lastTouchedAt: 1 }),
      row("up-text", text("Typed idea"), { lastTouchedAt: 2 }),
      row("up-file", FILE_ONLY, { lastTouchedAt: 3 }),
      row("up-image", IMAGE_ONLY, { lastTouchedAt: 4 }),
      row("up-foreign", text("From the laptop"), {
        ...foreign,
        lastTouchedAt: 5,
      }),
      row("up-foreign-empty", EMPTY_LANDING_DRAFT_CONTENT, {
        ...foreign,
        lastTouchedAt: 6,
      }),
      row(ACTIVE, text("In front"), { lastTouchedAt: 7 }),
    ];
  }

  /** The payload an older build saved: every draft open. */
  function saveUpgradePayload(): void {
    window.localStorage.setItem(
      LANDING_DRAFT_PERSIST_KEY,
      JSON.stringify({
        state: {
          drafts: upgradedRows(),
          omittedDrafts: [],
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

  it("ends with the active draft open, every draft with content closed and intact, and the empty ones gone", async () => {
    saveUpgradePayload();

    await rehydrate();

    expect(openDraftIds()).toEqual([ACTIVE]);
    const kept = new Map(
      upgradedRows()
        .filter(({ id }) => id !== "up-empty" && id !== "up-foreign-empty")
        .map((draft) => [draft.id, draft.content]),
    );
    expect(
      useLandingDraftStore
        .getState()
        .drafts.map(({ id }) => id)
        .sort(),
    ).toEqual([...kept.keys()].sort());
    for (const [id, content] of kept) {
      expect(rowOf(id)?.content).toEqual(content);
      expect(rowOf(id)?.closed).toBe(id !== ACTIVE);
    }
    expect(
      listedBeside(ACTIVE)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(["up-file", "up-foreign", "up-image", "up-text"]);
  });

  it("does not reopen them on a reload or when the host lists them again, and an empty draft dropped here stays dropped without looping", async () => {
    saveUpgradePayload();
    await rehydrate();
    await rehydrate();
    expect(openDraftIds()).toEqual([ACTIVE]);

    const writesFor = async (listed: number): Promise<number> => {
      const hostId = `host-listing-${String(listed)}`;
      const listedRow = (
        id: string,
        content: string,
        origin: "own" | "replica",
      ) => ({
        ...landingDocument(id, 1, content),
        ownerHostId: hostId,
        origin,
      });
      let writes = 0;
      const stop = useLandingDraftStore.subscribe(() => {
        writes += 1;
      });
      await listDraftsOnHost(
        [
          ...Array.from({ length: listed }, (_, index) =>
            listedRow(`up-listed-empty-${String(index)}`, "", "replica"),
          ),
          listedRow("up-foreign-empty", "", "replica"),
          listedRow("up-foreign", "From the laptop", "replica"),
          listedRow("up-text", "Typed idea", "own"),
        ],
        [],
        hostId,
      );
      stop();
      return writes;
    };
    const few = await writesFor(2);
    const many = await writesFor(20);

    expect(openDraftIds()).toEqual([ACTIVE]);
    expect(rowOf("up-foreign-empty")).toBeUndefined();
    expect(rowOf("up-text")?.closed).toBe(true);
    expect(rowOf("up-foreign")?.closed).toBe(true);
    // Each extra listed row costs at most one store write: no write feeds the next.
    expect(many - few).toBeLessThanOrEqual(18);
  });
});

describe("a host re-mint of the front draft", () => {
  it("keeps the successor open and in front, and leaves it the only open draft", async () => {
    pressNewTask();
    const [oldId] = openDraftIds();
    useLandingDraftStore
      .getState()
      .setDraftContent(oldId, text("Draft being re-minted"), null);
    adoptLandingDraft(oldId, OWNER_HOST_ID);
    const successorId = "remint-successor";

    await listDraftsOnHost(
      [
        {
          ...landingDocument(successorId, 2, "Draft being re-minted"),
          supersedes: oldId,
        },
      ],
      [],
      OWNER_HOST_ID,
    );

    expect(openDraftIds()).toEqual([successorId]);
    expect(useLandingDraftStore.getState().activeDraftId).toBe(successorId);
    expect(draftTabKeys()).toEqual([
      tabRefKey({ kind: "draft", id: successorId }),
    ]);
    expect(rowOf(oldId)).toBeUndefined();
    expect(rowOf(successorId)?.content).toEqual(text("Draft being re-minted"));
  });
});

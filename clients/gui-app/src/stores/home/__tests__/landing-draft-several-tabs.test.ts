import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  landingDocument,
  listDraftsOnHost,
  OWNER_HOST_ID,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import { setMobileApp } from "@/lib/mobile-app";
import { landingDraftKey } from "@/lib/persist";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { listDraftInventory } from "@/lib/drafts/draft-inventory";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  isOpenLandingDraft,
  landingDraftOpenHere,
  landingDraftRememberSynced,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { resumableLandingDraftId } from "@/stores/home/landing-draft-store";

const ACCOUNT = "several-tabs-account";
const OTHER_HOST = "several-tabs-other-host";
const THIRD_HOST = "several-tabs-third-host";
const FOURTH_HOST = "several-tabs-fourth-host";

function text(value: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: value }] }],
  };
}

function emptyLandingDocument(id: string, revision: number) {
  const document = landingDocument(id, revision, "");
  return {
    ...document,
    portable: {
      ...document.portable,
      content: EMPTY_LANDING_DRAFT_CONTENT,
    },
  };
}

async function landDrafts(ids: readonly string[]): Promise<void> {
  await listDraftsOnHost(
    ids.map((id) => landingDocument(id, 1, id)),
    [],
    OWNER_HOST_ID,
  );
}

function accountListing(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const id = `account-draft-${String(index)}`;
    const content = `synced text for ${id}`;
    const document = landingDocument(id, 1, content);
    return index % 2 === 0
      ? document
      : {
          ...document,
          origin: "replica" as const,
          ownerHostId: OTHER_HOST,
          adoption: { state: "adopted" as const, hostId: OTHER_HOST },
        };
  });
}

function openByHand(id: string): void {
  useLandingDraftStore.getState().openDraft(id);
  tabCommandCoordinator.activateTab({
    kind: "draft",
    draftId: id,
    settings: null,
    create: true,
  });
}

function openIds(): string[] {
  return useLandingDraftStore
    .getState()
    .drafts.filter(isOpenLandingDraft)
    .map(({ id }) => id)
    .sort();
}

function tabIds(): string[] {
  return useTabsStore
    .getState()
    .stripOrder.filter((ref) => ref.kind === "draft")
    .map(({ id }) => id)
    .sort();
}

function activeDraftId(): string | null {
  const state = useTabsStore.getState();
  const item = state.items.find(({ id }) => id === state.activeItemId);
  return item?.kind === "tab" && item.ref.kind === "draft" ? item.ref.id : null;
}

async function reloadBrowserState(): Promise<void> {
  resetDraftMirrorCoordinatorForTests();
  const savedStorage = Array.from(
    { length: window.localStorage.length },
    (_, index) => {
      const key = window.localStorage.key(index);
      return key === null
        ? null
        : ([key, window.localStorage.getItem(key)] as const);
    },
  ).filter((entry) => entry !== null);
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  window.localStorage.clear();
  for (const [key, value] of savedStorage) {
    if (value !== null) window.localStorage.setItem(key, value);
  }
  await useLandingDraftStore.persist.rehydrate();
  await useTabsStore.persist.rehydrate();
}

beforeEach(async () => {
  setMobileApp(false);
  window.localStorage.clear();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: ACCOUNT, userName: ACCOUNT, email: "" },
    contextMetadata: { userId: ACCOUNT, username: ACCOUNT },
  });
  __resetTabSyncCoordinatorForTesting();
  const reconciliationReady = Promise.resolve();
  installTabSyncCoordinator({ readyPromise: reconciliationReady });
  // The coordinator waits on the same promise and asked first, so it is ready
  // once this resolves.
  await reconciliationReady;
});

afterEach(() => {
  setMobileApp(false);
  resetDraftMirrorCoordinatorForTests();
  __resetTabSyncCoordinatorForTesting();
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
  window.localStorage.clear();
});

describe("several landing draft tabs", () => {
  it("desktop keeps both typed drafts open when a second draft is opened", async () => {
    await landDrafts(["first", "second"]);
    openByHand("first");
    useLandingDraftStore
      .getState()
      .setDraftContent("first", text("first text"), null);
    openByHand("second");
    useLandingDraftStore
      .getState()
      .setDraftContent("second", text("second text"), null);

    expect(openIds()).toEqual(["first", "second"]);
    expect(tabIds()).toEqual(["first", "second"]);
    expect(
      useLandingDraftStore.getState().drafts.map(({ content }) => content),
    ).toEqual([text("first text"), text("second text")]);
  });

  it("desktop browser reload restores both typed draft tabs", async () => {
    await landDrafts(["first", "second"]);
    for (const id of ["first", "second"]) {
      openByHand(id);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, text(`${id} text`), null);
    }

    await reloadBrowserState();

    expect(openIds()).toEqual(["first", "second"]);
    expect(tabIds()).toEqual(["first", "second"]);
    for (const id of ["first", "second"]) {
      expect(
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
          ?.content,
      ).toEqual(text(`${id} text`));
    }
  });

  it("closing one of three desktop drafts keeps the other tabs and the closed text", async () => {
    await landDrafts(["first", "second", "third"]);
    for (const id of ["first", "second", "third"]) {
      openByHand(id);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, text(`${id} text`), null);
    }

    useLandingDraftStore.getState().closeDraft("second");

    expect(openIds()).toEqual(["first", "third"]);
    expect(tabIds()).toEqual(["first", "third"]);
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "second"),
    ).toMatchObject({ closed: true, content: text("second text") });
    expect(
      listDraftInventory({
        scope: { surface: "landing", activeDraftId: "first" },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }).map(({ id }) => id),
    ).toContain("second");
  });

  it("the phone keeps one tab when a second typed draft is opened", async () => {
    setMobileApp(true);
    await landDrafts(["first", "second"]);
    openByHand("first");
    useLandingDraftStore
      .getState()
      .setDraftContent("first", text("phone text"), null);
    openByHand("second");

    expect(openIds()).toEqual(["second"]);
    expect(tabIds()).toEqual(["second"]);
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "first"),
    ).toMatchObject({ closedOnThisDevice: true, content: text("phone text") });
  });

  it("on the phone, a 300 row listing opens no tabs until the person opens one", async () => {
    setMobileApp(true);
    await listDraftsOnHost(accountListing(300), [], OTHER_HOST);
    expect(tabIds()).toEqual([]);

    openByHand("account-draft-42");
    useLandingDraftStore
      .getState()
      .setDraftContent("account-draft-42", text("phone typed text"), null);

    expect(openIds()).toEqual(["account-draft-42"]);
    expect(tabIds()).toEqual(["account-draft-42"]);
    expect(
      listDraftInventory({
        scope: { surface: "landing", activeDraftId: "account-draft-42" },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }),
    ).toHaveLength(299);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "account-draft-42")?.content,
    ).toEqual(text("phone typed text"));
  });

  it("on the phone, listing 300 drafts preserves the one the person already opened", async () => {
    setMobileApp(true);
    await listDraftsOnHost(accountListing(300), [], OWNER_HOST_ID);
    openByHand("account-draft-42");
    useLandingDraftStore
      .getState()
      .setDraftContent("account-draft-42", text("person's phone edit"), null);
    await listDraftsOnHost(accountListing(300), [], OTHER_HOST);

    expect(openIds()).toEqual(["account-draft-42"]);
    expect(tabIds()).toEqual(["account-draft-42"]);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "account-draft-42")?.content,
    ).toEqual(text("person's phone edit"));
  });

  it("desktop keeps two typed tabs and their text through reload and a second 300 row listing", async () => {
    const localDraftIds = [
      useLandingDraftStore.getState().createDraft(null),
      useLandingDraftStore.getState().createDraft(null),
    ];
    for (const [index, id] of localDraftIds.entries()) {
      openByHand(id);
      useLandingDraftStore
        .getState()
        .setDraftContent(
          id,
          text(`person's local edit ${String(index + 1)}`),
          null,
        );
    }

    await listDraftsOnHost(accountListing(300), [], OWNER_HOST_ID);
    expect(tabIds()).toEqual([...localDraftIds].sort());
    await reloadBrowserState();

    await listDraftsOnHost(accountListing(300), [], OTHER_HOST);

    expect(openIds()).toEqual([...localDraftIds].sort());
    expect(tabIds()).toEqual([...localDraftIds].sort());
    for (const [index, id] of localDraftIds.entries()) {
      expect(
        useLandingDraftStore.getState().drafts.find((draft) => draft.id === id)
          ?.content,
      ).toEqual(text(`person's local edit ${String(index + 1)}`));
    }
  });

  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])("a clean replacement takes over the tab on $label", async ({ mobile }) => {
    setMobileApp(mobile);
    await landDrafts(["ancestor"]);
    openByHand("ancestor");
    const successor = {
      ...landingDocument("successor", 2, "successor synced text"),
      supersedes: "ancestor",
    };
    await listDraftsOnHost([successor], ["ancestor"], OTHER_HOST);

    expect(openIds()).toEqual(["successor"]);
    expect(tabIds()).toEqual(["successor"]);
    expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
      "successor",
    ]);
    expect(useLandingDraftStore.getState().drafts[0]?.content).toEqual(
      text("successor synced text"),
    );
  });

  it("keeps dirty background words and the front tab when its replacement arrives", async () => {
    await landDrafts(["ancestor"]);
    openByHand("ancestor");
    useLandingDraftStore
      .getState()
      .setDraftContent("ancestor", text("local unsent words"), null);
    const dirtyAncestor = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === "ancestor");
    expect(dirtyAncestor?.generation).toBeGreaterThan(
      dirtyAncestor?.syncedGeneration ?? -1,
    );
    openByHand("front");
    const successor = {
      ...landingDocument("successor", 2, "remote replacement words"),
      supersedes: "ancestor",
    };
    await listDraftsOnHost([successor], ["ancestor"], OTHER_HOST);

    expect(tabIds()).toEqual(["ancestor", "front"]);
    expect(openIds()).toEqual(["ancestor", "front"]);
    expect(activeDraftId()).toBe("front");
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "ancestor")
        ?.content,
    ).toEqual(text("local unsent words"));
    expect(tabIds()).not.toContain("successor");
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "successor")?.content,
    ).toEqual(text("remote replacement words"));
    expect(
      listDraftInventory({
        scope: { surface: "landing", activeDraftId: "front" },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }).map(({ id }) => id),
    ).toEqual(expect.arrayContaining(["ancestor", "successor"]));
  });

  it("replaces an open clean replica tab while keeping a typed front tab selected", async () => {
    const replica = {
      ...landingDocument("replica-ancestor", 1, "replica words"),
      origin: "replica" as const,
      ownerHostId: OTHER_HOST,
      adoption: { state: "adopted" as const, hostId: OTHER_HOST },
    };
    await listDraftsOnHost([replica], [], OWNER_HOST_ID);
    openByHand("replica-ancestor");
    openByHand("new-front");
    useLandingDraftStore
      .getState()
      .setDraftContent("new-front", text("words typed in the front tab"), null);
    await listDraftsOnHost(
      [
        {
          ...landingDocument("replica-successor", 2, "replacement words"),
          supersedes: "replica-ancestor",
        },
      ],
      [],
      OTHER_HOST,
    );

    expect(
      useTabsStore
        .getState()
        .stripOrder.filter((ref) => ref.kind === "draft")
        .map(({ id }) => id),
    ).toEqual(["replica-successor", "new-front"]);
    expect(activeDraftId()).toBe("new-front");
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "new-front")?.content,
    ).toEqual(text("words typed in the front tab"));
    const successor = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === "replica-successor");
    expect(successor?.content).toEqual(text("replacement words"));
    if (successor === undefined) throw new Error("expected the successor");
    expect(landingDraftOpenHere(successor)).toBe(true);
  });

  it("keeps a typed front tab when a replacement follows a truly absent replica", async () => {
    const replica = {
      ...landingDocument("absent-replica", 1, "replica words"),
      origin: "replica" as const,
      ownerHostId: OTHER_HOST,
      adoption: { state: "adopted" as const, hostId: OTHER_HOST },
    };
    await listDraftsOnHost([replica], [], OWNER_HOST_ID);
    openByHand("absent-replica");
    await listDraftsOnHost([], [], OTHER_HOST);
    expect(tabIds()).toEqual([]);
    expect(useLandingDraftStore.getState().drafts).toEqual([]);

    openByHand("new-front");
    useLandingDraftStore
      .getState()
      .setDraftContent("new-front", text("words typed in the front tab"), null);
    await listDraftsOnHost(
      [
        {
          ...landingDocument("absent-successor", 2, "replacement words"),
          supersedes: "absent-replica",
        },
      ],
      [],
      THIRD_HOST,
    );

    expect(tabIds()).toEqual(["new-front"]);
    expect(activeDraftId()).toBe("new-front");
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "new-front")?.content,
    ).toEqual(text("words typed in the front tab"));
    const successor = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === "absent-successor");
    expect(successor?.content).toEqual(text("replacement words"));
    if (successor === undefined)
      throw new Error("expected the successor in Drafts");
    expect(landingDraftOpenHere(successor)).toBe(false);
    expect(
      listDraftInventory({
        scope: { surface: "landing", activeDraftId: "new-front" },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }).map(({ id }) => id),
    ).toContain("absent-successor");
  });

  it.each([
    { label: "desktop with A in front", mobile: false, openFront: false },
    { label: "desktop with X in front", mobile: false, openFront: true },
    { label: "phone with A in front", mobile: true, openFront: false },
  ])(
    "keeps a synced predecessor's tab after restart when its successor is listed on $label",
    async ({ mobile, openFront }) => {
      setMobileApp(mobile);
      await landDrafts(["restart-predecessor"]);
      openByHand("restart-predecessor");
      useLandingDraftStore
        .getState()
        .setDraftContent(
          "restart-predecessor",
          text("edited predecessor"),
          null,
        );
      if (openFront) openByHand("restart-front");

      await listDraftsOnHost(
        [
          {
            ...landingDocument("restart-successor", 2, "successor text"),
            supersedes: "restart-predecessor",
          },
        ],
        ["restart-predecessor"],
        OTHER_HOST,
      );
      expect(tabIds()).toEqual(
        openFront
          ? ["restart-front", "restart-predecessor"]
          : ["restart-predecessor"],
      );
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === "restart-successor")?.content,
      ).toEqual(text("successor text"));

      const predecessor = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "restart-predecessor");
      if (predecessor === undefined)
        throw new Error("expected the predecessor");
      landingDraftRememberSynced(
        "restart-predecessor",
        3,
        predecessor.generation,
        OWNER_HOST_ID,
      );
      await reloadBrowserState();
      await listDraftsOnHost(
        [
          {
            ...landingDocument("restart-successor", 3, "successor text"),
            supersedes: "restart-predecessor",
          },
        ],
        [],
        THIRD_HOST,
      );

      expect(tabIds()).toEqual(
        openFront
          ? ["restart-front", "restart-predecessor"]
          : ["restart-predecessor"],
      );
      expect(activeDraftId()).toBe(
        openFront ? "restart-front" : "restart-predecessor",
      );
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === "restart-predecessor")?.content,
      ).toEqual(text("edited predecessor"));
      if (mobile && !openFront) {
        expect(resumableLandingDraftId()).toBe("restart-predecessor");
      }
    },
  );

  it.each([
    { label: "desktop", mobile: false },
    { label: "phone", mobile: true },
  ])("keeps dirty front words on $label when replaced", async ({ mobile }) => {
    setMobileApp(mobile);
    await landDrafts(["ancestor"]);
    openByHand("ancestor");
    useLandingDraftStore
      .getState()
      .setDraftContent("ancestor", text("front local words"), null);
    await listDraftsOnHost(
      [
        {
          ...landingDocument("successor", 2, "remote replacement words"),
          supersedes: "ancestor",
        },
      ],
      ["ancestor"],
      OTHER_HOST,
    );

    expect(tabIds()).toEqual(["ancestor"]);
    expect(openIds()).toEqual(["ancestor"]);
    expect(useLandingDraftStore.getState().activeDraftId).toBe("ancestor");
    if (mobile) expect(resumableLandingDraftId()).toBe("ancestor");
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "ancestor")
        ?.content,
    ).toEqual(text("front local words"));
    expect(tabIds()).not.toContain("successor");
  });

  it("keeps a pending editor write when its replacement arrives", async () => {
    await landDrafts(["ancestor"]);
    openByHand("ancestor");
    const runtime = draftRuntimeRegistry.getOrHydrate("ancestor");
    if (runtime === null) throw new Error("expected the draft runtime");
    runtime.setSnapshot(text("pending editor words"), null);
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "ancestor")
        ?.content,
    ).not.toEqual(text("pending editor words"));
    await listDraftsOnHost(
      [
        {
          ...landingDocument("successor", 2, "remote replacement words"),
          supersedes: "ancestor",
        },
      ],
      ["ancestor"],
      OTHER_HOST,
    );

    expect(tabIds()).toEqual(["ancestor"]);
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "ancestor")
        ?.content,
    ).toEqual(text("pending editor words"));
  });

  it("does not create a duplicate when a dirty draft and replacement have identical content", async () => {
    await landDrafts(["ancestor"]);
    openByHand("ancestor");
    const matchingContent = text("same words in both drafts");
    const sameWorkspace = {
      folders: ["/project"],
      folderInfoByPath: {},
      primaryPath: "/project",
    };
    useLandingDraftStore.setState((state) => ({
      drafts: state.drafts.map((draft) =>
        draft.id === "ancestor"
          ? { ...draft, workspace: sameWorkspace }
          : draft,
      ),
    }));
    useLandingDraftStore
      .getState()
      .setDraftContent("ancestor", matchingContent, null);
    await listDraftsOnHost(
      [
        {
          ...landingDocument("successor", 2, "same words in both drafts"),
          supersedes: "ancestor",
          workspace: sameWorkspace,
        },
      ],
      ["ancestor"],
      OTHER_HOST,
    );

    expect(tabIds()).toEqual(["successor"]);
    expect(openIds()).toEqual(["successor"]);
    expect(useLandingDraftStore.getState().drafts.map(({ id }) => id)).toEqual([
      "successor",
    ]);
  });

  it("keeps a dirty predecessor through repeated replacement listings before and after its ack", async () => {
    await landDrafts(["ancestor"]);
    openByHand("ancestor");
    useLandingDraftStore
      .getState()
      .setDraftContent("ancestor", text("unsent predecessor words"), null);
    openByHand("front");
    const replacement = (revision: number) => ({
      ...landingDocument(
        "successor",
        revision,
        `remote text ${String(revision)}`,
      ),
      supersedes: "ancestor",
    });
    const ancestor = useLandingDraftStore
      .getState()
      .drafts.find(({ id }) => id === "ancestor");
    if (ancestor === undefined) throw new Error("expected the predecessor row");

    await listDraftsOnHost([replacement(2)], ["ancestor"], OTHER_HOST);
    expect(tabIds()).toEqual(["ancestor", "front"]);
    await listDraftsOnHost([replacement(3)], [], THIRD_HOST);
    expect(tabIds()).toEqual(["ancestor", "front"]);
    landingDraftRememberSynced(
      "ancestor",
      3,
      ancestor.generation,
      OWNER_HOST_ID,
    );
    await listDraftsOnHost([replacement(4)], [], FOURTH_HOST);

    expect(tabIds()).toEqual(["ancestor", "front"]);
    expect(activeDraftId()).toBe("front");
    expect(
      useLandingDraftStore.getState().drafts.find(({ id }) => id === "ancestor")
        ?.content,
    ).toEqual(text("unsent predecessor words"));
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "successor")?.content,
    ).toEqual(text("remote text 4"));
  });

  const closedReplacementCases = [
    {
      label: "delete then replacement",
      deleteFirst: true,
      reloadAfterClose: false,
      reloadBetween: false,
    },
    {
      label: "replacement then delete",
      deleteFirst: false,
      reloadAfterClose: false,
      reloadBetween: false,
    },
    {
      label: "reload after close",
      deleteFirst: true,
      reloadAfterClose: true,
      reloadBetween: false,
    },
    {
      label: "reload between delete and replacement",
      deleteFirst: true,
      reloadAfterClose: false,
      reloadBetween: true,
    },
  ];
  const closedReplacementRuns = closedReplacementCases.flatMap((scenario) =>
    [false, true].flatMap((mobile) =>
      [false, true].map((replica) => ({
        ...scenario,
        mobile,
        replica,
        sourceLabel: replica ? "replica" : "own",
      })),
    ),
  );

  it.each(closedReplacementRuns)(
    "does not reopen a closed $sourceLabel draft on $label (phone: $mobile)",
    async (scenario) => {
      setMobileApp(scenario.mobile);
      const listedAncestor = landingDocument(
        "closed-ancestor",
        1,
        "closed typed text",
      );
      const ancestor = scenario.replica
        ? {
            ...listedAncestor,
            origin: "replica" as const,
            ownerHostId: OTHER_HOST,
            adoption: { state: "adopted" as const, hostId: OTHER_HOST },
          }
        : listedAncestor;
      await listDraftsOnHost([ancestor], [], OWNER_HOST_ID);
      openByHand("closed-ancestor");
      useLandingDraftStore
        .getState()
        .setDraftContent("closed-ancestor", text("closed typed text"), null);
      useLandingDraftStore.getState().closeDraft("closed-ancestor");
      if (scenario.reloadAfterClose) await reloadBrowserState();
      const successor = {
        ...landingDocument("closed-successor", 2, "replacement text"),
        supersedes: "closed-ancestor",
      };
      if (scenario.deleteFirst) {
        await listDraftsOnHost([], ["closed-ancestor"], OTHER_HOST);
        if (scenario.reloadBetween) await reloadBrowserState();
        await listDraftsOnHost([successor], [], THIRD_HOST);
      } else {
        await listDraftsOnHost([successor], ["closed-ancestor"], OTHER_HOST);
      }

      expect(tabIds()).toEqual([]);
      expect(openIds()).toEqual([]);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === "closed-successor")?.content,
      ).toEqual(text("replacement text"));
      expect(
        listDraftInventory({
          scope: { surface: "landing", activeDraftId: null },
          filter: "current",
          landing: useLandingDraftStore.getState().drafts,
          composer: {},
          newChat: {},
          openChatDraftKeys: new Set(),
          liveSessionHostIds: new Set(),
        }).map(({ id }) => id),
      ).toContain("closed-successor");
    },
  );

  const cleanReplacementVariants = [false, true].flatMap((mobile) =>
    [false, true].map((replica) => ({
      mobile,
      replica,
      sourceLabel: replica ? "replica" : "own",
    })),
  );

  it.each(cleanReplacementVariants)(
    "keeps the successor in Drafts after delete then replacement for a clean $sourceLabel on phone: $mobile",
    async ({ mobile, replica }) => {
      setMobileApp(mobile);
      const listedAncestor = landingDocument(
        "open-ancestor",
        1,
        "ancestor text",
      );
      const ancestor = replica
        ? {
            ...listedAncestor,
            origin: "replica" as const,
            ownerHostId: OTHER_HOST,
            adoption: { state: "adopted" as const, hostId: OTHER_HOST },
          }
        : listedAncestor;
      await listDraftsOnHost([ancestor], [], OWNER_HOST_ID);
      openByHand("open-ancestor");
      await listDraftsOnHost([], ["open-ancestor"], OTHER_HOST);
      const successor = {
        ...landingDocument("open-successor", 2, "replacement text"),
        supersedes: "open-ancestor",
      };
      await listDraftsOnHost([successor], [], THIRD_HOST);

      expect(tabIds()).toEqual([]);
      expect(openIds()).toEqual([]);
      const successorDraft = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "open-successor");
      expect(successorDraft?.content).toEqual(text("replacement text"));
      if (successorDraft === undefined)
        throw new Error("expected the successor in Drafts");
      expect(landingDraftOpenHere(successorDraft)).toBe(false);
      expect(
        listDraftInventory({
          scope: { surface: "landing", activeDraftId: null },
          filter: "current",
          landing: useLandingDraftStore.getState().drafts,
          composer: {},
          newChat: {},
          openChatDraftKeys: new Set(),
          liveSessionHostIds: new Set(),
        }).map(({ id }) => id),
      ).toContain("open-successor");
    },
  );

  it.each(cleanReplacementVariants)(
    "hands the open clean $sourceLabel predecessor's tab over on replacement then delete (phone: $mobile)",
    async ({ mobile, replica }) => {
      setMobileApp(mobile);
      const listedAncestor = landingDocument(
        "open-ancestor",
        1,
        "ancestor text",
      );
      const ancestor = replica
        ? {
            ...listedAncestor,
            origin: "replica" as const,
            ownerHostId: OTHER_HOST,
            adoption: { state: "adopted" as const, hostId: OTHER_HOST },
          }
        : listedAncestor;
      await listDraftsOnHost([ancestor], [], OWNER_HOST_ID);
      openByHand("open-ancestor");
      const successor = {
        ...landingDocument("open-successor", 2, "replacement text"),
        supersedes: "open-ancestor",
      };
      await listDraftsOnHost([successor], ["open-ancestor"], OTHER_HOST);

      expect(tabIds()).toEqual(["open-successor"]);
      expect(openIds()).toEqual(["open-successor"]);
    },
  );

  it.each([
    { label: "desktop background", mobile: false, openFront: true },
    { label: "phone front", mobile: true, openFront: false },
  ])(
    "preserves local words when delete arrives before replacement on $label",
    async ({ mobile, openFront }) => {
      setMobileApp(mobile);
      await landDrafts(["delete-first-ancestor"]);
      openByHand("delete-first-ancestor");
      useLandingDraftStore
        .getState()
        .setDraftContent(
          "delete-first-ancestor",
          text("local words survive"),
          null,
        );
      if (openFront) openByHand("other-front");
      await listDraftsOnHost([], ["delete-first-ancestor"], OTHER_HOST);
      await listDraftsOnHost(
        [
          {
            ...landingDocument("delete-first-successor", 2, "remote words"),
            supersedes: "delete-first-ancestor",
          },
        ],
        [],
        THIRD_HOST,
      );

      expect(tabIds()).toEqual(
        openFront
          ? ["delete-first-ancestor", "other-front"]
          : ["delete-first-ancestor"],
      );
      expect(openIds()).toContain("delete-first-ancestor");
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === "delete-first-ancestor")?.content,
      ).toEqual(text("local words survive"));
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === "delete-first-successor")?.content,
      ).toEqual(text("remote words"));
      expect(tabIds()).not.toContain("delete-first-successor");
    },
  );

  it.each(
    [
      { label: "desktop", mobile: false },
      { label: "phone", mobile: true },
    ].flatMap((device) =>
      [false, true].map((replica) => ({
        ...device,
        replica,
        sourceLabel: replica ? "replica" : "own",
      })),
    ),
  )(
    "keeps the successor in Drafts after an absent-row listing on $label ($sourceLabel)",
    async ({ mobile, replica }) => {
      setMobileApp(mobile);
      const listedAncestor = landingDocument(
        "absent-ancestor",
        1,
        "ancestor text",
      );
      const ancestor = replica
        ? {
            ...listedAncestor,
            origin: "replica" as const,
            ownerHostId: OTHER_HOST,
            adoption: { state: "adopted" as const, hostId: OTHER_HOST },
          }
        : listedAncestor;
      await listDraftsOnHost([ancestor], [], OWNER_HOST_ID);
      openByHand("absent-ancestor");
      resetDraftMirrorCoordinatorForTests();
      await listDraftsOnHost([], [], replica ? OTHER_HOST : OWNER_HOST_ID);
      await listDraftsOnHost(
        [
          {
            ...landingDocument("absent-successor", 2, "replacement text"),
            supersedes: "absent-ancestor",
          },
        ],
        [],
        THIRD_HOST,
      );

      expect(tabIds()).toEqual([]);
      expect(openIds()).toEqual([]);
      const successorDraft = useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === "absent-successor");
      expect(successorDraft?.content).toEqual(text("replacement text"));
      if (successorDraft === undefined)
        throw new Error("expected the successor in Drafts");
      expect(landingDraftOpenHere(successorDraft)).toBe(false);
      expect(
        listDraftInventory({
          scope: { surface: "landing", activeDraftId: null },
          filter: "current",
          landing: useLandingDraftStore.getState().drafts,
          composer: {},
          newChat: {},
          openChatDraftKeys: new Set(),
          liveSessionHostIds: new Set(),
        }).map(({ id }) => id),
      ).toContain("absent-successor");
    },
  );

  it("does not transfer an open tab across a restart after its predecessor is deleted", async () => {
    await landDrafts(["restart-ancestor"]);
    openByHand("restart-ancestor");
    await listDraftsOnHost([], ["restart-ancestor"], OTHER_HOST);
    await reloadBrowserState();
    await listDraftsOnHost(
      [
        {
          ...landingDocument("restart-successor", 2, "restart replacement"),
          supersedes: "restart-ancestor",
        },
      ],
      [],
      THIRD_HOST,
    );

    expect(tabIds()).toEqual([]);
    expect(openIds()).toEqual([]);
    expect(
      listDraftInventory({
        scope: { surface: "landing", activeDraftId: null },
        filter: "current",
        landing: useLandingDraftStore.getState().drafts,
        composer: {},
        newChat: {},
        openChatDraftKeys: new Set(),
        liveSessionHostIds: new Set(),
      }).map(({ id }) => id),
    ).toContain("restart-successor");
  });

  it("a successor of a draft that is not open here does not get a tab", async () => {
    await landDrafts(["closed-ancestor"]);
    const successor = {
      ...landingDocument("closed-successor", 2, "successor text"),
      supersedes: "closed-ancestor",
    };
    await listDraftsOnHost([successor], ["closed-ancestor"], OTHER_HOST);

    expect(openIds()).toEqual([]);
    expect(tabIds()).toEqual([]);
  });

  it("keeps own and replica drafts closed here when the host lists them open again", async () => {
    const own = landingDocument("own-closed-here", 1, "own synced text");
    const replica = {
      ...landingDocument("replica-closed-here", 1, "replica synced text"),
      origin: "replica" as const,
      ownerHostId: OTHER_HOST,
      adoption: { state: "adopted" as const, hostId: OTHER_HOST },
    };
    await listDraftsOnHost([own, replica], [], OWNER_HOST_ID);
    for (const id of [own.draftId, replica.draftId]) {
      openByHand(id);
      useLandingDraftStore
        .getState()
        .setDraftContent(id, text(`typed ${id}`), null);
      useLandingDraftStore.getState().closeDraft(id);
    }

    resetDraftMirrorCoordinatorForTests();
    await listDraftsOnHost(
      [
        { ...own, revision: 2 },
        { ...replica, revision: 2 },
      ],
      [],
      OWNER_HOST_ID,
    );

    expect(openIds()).toEqual([]);
    expect(tabIds()).toEqual([]);
    for (const id of [own.draftId, replica.draftId]) {
      expect(
        useLandingDraftStore.getState().drafts.find((row) => row.id === id),
      ).toMatchObject({ closed: true, content: text(`typed ${id}`) });
    }
  });

  it("treats an omitted row without the saved flag as closed and an explicit false as open", async () => {
    const missingFlagId = "omitted-without-flag";
    const openFlagId = "omitted-saved-open";
    await listDraftsOnHost(
      [
        emptyLandingDocument(missingFlagId, 1),
        emptyLandingDocument(openFlagId, 1),
      ],
      [],
      OWNER_HOST_ID,
    );
    const currentRows = useLandingDraftStore.getState().drafts;
    const adoptionHostId = currentRows.find(
      ({ id }) => id === missingFlagId,
    )?.adoption;
    if (adoptionHostId?.state !== "adopted")
      throw new Error("expected the listed row to be adopted");
    useLandingDraftStore.setState({
      drafts: [],
      omittedDrafts: new Map([
        [
          missingFlagId,
          {
            id: missingFlagId,
            adoptionHostId: adoptionHostId.hostId,
            closed: false,
            closedOnThisDevice: true,
          },
        ],
        [
          openFlagId,
          {
            id: openFlagId,
            adoptionHostId: adoptionHostId.hostId,
            closed: false,
            closedOnThisDevice: false,
          },
        ],
      ]),
      activeDraftId: null,
    });
    const raw = window.localStorage.getItem(landingDraftKey(ACCOUNT));
    if (raw === null) throw new Error("expected the omitted rows to persist");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !isRecord(parsed.state))
      throw new Error("expected a persisted draft state");
    const persistedRows = parsed.state.omittedDrafts;
    if (!Array.isArray(persistedRows))
      throw new Error("expected persisted omitted rows");
    const legacyRows = persistedRows.map((row) => {
      if (!isRecord(row)) throw new Error("expected an omitted row");
      if (row.id !== missingFlagId) return row;
      const { closedOnThisDevice: _closedOnThisDevice, ...legacy } = row;
      return legacy;
    });
    window.localStorage.setItem(
      landingDraftKey(ACCOUNT),
      JSON.stringify({
        ...parsed,
        state: { ...parsed.state, omittedDrafts: legacyRows },
      }),
    );
    await useLandingDraftStore.persist.rehydrate();

    await listDraftsOnHost(
      [
        emptyLandingDocument(missingFlagId, 2),
        emptyLandingDocument(openFlagId, 2),
      ],
      [],
      OTHER_HOST,
    );

    expect(tabIds()).toEqual([openFlagId]);
    expect(openIds()).toEqual([openFlagId]);
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === missingFlagId),
    ).toMatchObject({ closedOnThisDevice: true });
    expect(
      useLandingDraftStore
        .getState()
        .drafts.find(({ id }) => id === openFlagId),
    ).not.toHaveProperty("closedOnThisDevice");
  });
});

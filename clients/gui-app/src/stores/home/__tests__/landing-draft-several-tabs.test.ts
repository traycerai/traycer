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
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { EMPTY_LANDING_DRAFT_CONTENT } from "@/stores/home/landing-draft-content";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useTabsStore } from "@/stores/tabs/store";

const ACCOUNT = "several-tabs-account";
const OTHER_HOST = "several-tabs-other-host";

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

async function reloadBrowserState(): Promise<void> {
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
  installTabSyncCoordinator({ readyPromise: Promise.resolve() });
  await Promise.resolve();
  await Promise.resolve();
});

afterEach(() => {
  setMobileApp(false);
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
  ])(
    "a successor takes over an open draft's tab on $label",
    async ({ mobile }) => {
      setMobileApp(mobile);
      await landDrafts(["ancestor"]);
      openByHand("ancestor");
      useLandingDraftStore
        .getState()
        .setDraftContent("ancestor", text("ancestor typed text"), null);
      const successor = {
        ...landingDocument("successor", 2, "successor synced text"),
        supersedes: "ancestor",
      };
      await listDraftsOnHost([successor], ["ancestor"], OTHER_HOST);

      expect(openIds()).toEqual(["successor"]);
      expect(tabIds()).toEqual(["successor"]);
      expect(
        useLandingDraftStore
          .getState()
          .drafts.find(({ id }) => id === "successor")?.content,
      ).toEqual(text("successor synced text"));
    },
  );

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

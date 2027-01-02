import {
  USER,
  NAME,
  doc,
  listedDocument,
  type Tab,
  events,
  openTab,
  act,
  deliver,
  drafts,
  draftOf,
  textOf,
  storedText,
  type,
  create,
  twoTabs,
} from "./landing-draft-two-tabs-support";
import { describe, expect, it, vi } from "vitest";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

describe("start-page drafts in two browser tabs", () => {
  const applies = (tab: Tab, text: string, revision: number) =>
    act(tab, () =>
      tab.store.applyLandingHostDocument(
        {
          ...listedDocument,
          revision,
          origin: revision === 0 ? "replica" : "own",
          portable: { ...listedDocument.portable, content: doc(text) },
        },
        doc(text),
      ),
    );

  /** The computer has draft "one", and then the cloud's older `text` covers it. */
  function coverWith(tab: Tab, text: string): void {
    act(tab, () =>
      tab.store.landingDraftRememberSynced(
        "one",
        3,
        draftOf(tab, "one")?.generation ?? 0,
        { ownerHostId: "host-1", numberedBy: undefined },
      ),
    );
    applies(tab, "first and 26 letters", 3);
    applies(tab, text, 0);
  }

  /** Both tabs show the cloud's older text over a draft that was theirs. */
  async function coveredInBoth() {
    const [a, b] = await twoTabs();
    coverWith(a, "first");
    await deliver([a, b]);
    const edits = (tab: Tab): void => {
      act(tab, () => {
        drafts(tab).forkDraft("one", "two");
        drafts(tab).endForkedDraft("one");
      });
      type(tab, "two", "first word");
    };
    return { a, b, applies, edits };
  }

  it("leaves a draft the cloud's older text covered when the other tab edits that text", async () => {
    const { a, b, applies, edits } = await coveredInBoth();

    edits(b);
    await deliver([a, b]);
    applies(a, "first", 0);
    await deliver([a, b]);

    for (const tab of [a, b])
      expect(drafts(tab).drafts).toMatchObject([
        { id: "two", content: doc("first word"), supersedes: null },
      ]);
    applies(a, "first and 26 letters", 3);
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(textOf(tab, "one")).toContain("26 letters");
  });

  it.each([
    { how: "deletes it", leaves: false },
    { how: "types over the cloud's text in it", leaves: true },
  ])(
    "moves a tab to its next draft, and its address with it, when the other tab $how",
    async ({ leaves }) => {
      const a = await openTab(1);
      const b = await openTab(2);
      const { tabCommandCoordinator } =
        await import("@/stores/tabs/tab-command-coordinator");
      const { useTabsStore } = await import("@/stores/tabs/store");
      tabCommandCoordinator.resetReconciliationForTesting();
      tabCommandCoordinator.installSourceReconciliation();
      create(b, "older", "older text");
      create(b, "one", "first and 26 letters");
      await deliver([a, b]);
      const shown = () => useTabsStore.getState().activeItemId;
      act(b, () =>
        tabCommandCoordinator.activateTab({
          kind: "draft",
          draftId: "one",
          settings: null,
          create: false,
        }),
      );
      expect(shown()).toBe("tab:draft:one");
      const heard = vi.fn(shown);
      b.store.subscribeDraftEndedElsewhere(heard);

      if (leaves) {
        coverWith(a, "first");
        await deliver([a, b]);
        act(a, () => {
          drafts(a).forkDraft("one", "two");
          drafts(a).endForkedDraft("one");
        });
      } else act(a, () => drafts(a).deleteDraft("one"));
      await deliver([a, b]);

      expect(shown()).toBe("tab:draft:older");
      // By the time it hears, the strip has moved: the address goes there.
      expect(heard).toHaveLastReturnedWith("tab:draft:older");
      expect(textOf(b, "older")).toBe(JSON.stringify(doc("older text")));
    },
  );

  it("never saves a key typed over the cloud's text under the draft's own id", async () => {
    const { a, b, applies } = await coveredInBoth();
    const editor = act(a, () => a.registry.draftRuntimeRegistry.attach("one"));
    if (editor === null) throw new Error("expected the draft editor");

    editor.setSnapshot(doc("first w"), null);
    act(a, () => {
      drafts(a).forkDraft("one", "two");
      drafts(a).endForkedDraft("one");
      // The old editor sends one more key before it is gone.
      editor.setSnapshot(doc("first wo"), null);
      editor.flush();
    });

    expect(
      events
        .filter(({ key }) => key === landingDraftRowKey(NAME, "one", false))
        .map(({ newValue }) => newValue),
    ).toEqual([null]);
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(drafts(tab).drafts.map(({ id }) => id)).toEqual(["two"]);

    applies(b, "first and 26 letters", 3);
    await deliver([a, b]);
    act(a, () => {
      editor.setSnapshot(doc("first wor"), null);
      editor.flush();
    });
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(draftOf(tab, "one")).toMatchObject({
        origin: "own",
        content: doc("first and 26 letters"),
      });
  });

  it("keeps the computer's text when a tab that has not heard of it types over the old one", async () => {
    const { a, b, applies } = await coveredInBoth();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    if (editor === null) throw new Error("expected the draft editor");
    applies(a, "first and 26 letters", 4);

    editor.setSnapshot(doc("first w"), null);
    act(b, () => {
      drafts(b).forkDraft("one", "two");
      drafts(b).endForkedDraft("one");
    });

    expect(draftOf(b, "two")).toMatchObject({
      content: doc("first w"),
      supersedes: null,
    });
    expect(draftOf(b, "one")).toMatchObject({
      origin: "own",
      closedOnThisDevice: true,
    });
    await deliver([a, b]);
    for (const tab of [a, b])
      expect(textOf(tab, "one")).toContain("26 letters");
    expect(storedText("one")).toContain("26 letters");
  });

  it("keeps the computer's text when a tab that has not heard of it deletes or sends the old one", async () => {
    const { a, b, applies } = await coveredInBoth();
    applies(a, "first and 26 letters", 4);

    act(b, () => drafts(b).deleteDraft("one"));
    await deliver([a, b]);

    for (const tab of [a, b])
      expect(textOf(tab, "one")).toContain("26 letters");
  });

  it("empties its drafts and puts no row back when another tab clears local data", async () => {
    const [a, b] = await twoTabs();

    act(a, () => {
      window.localStorage.setItem(phoneDraftLifetimeKey, "clearing:next");
      window.localStorage.removeItem(landingDraftRowKey(NAME, "one", false));
    });
    await deliver([a, b]);

    expect(drafts(b).drafts).toEqual([]);
    expect(storedText("one")).toBe("");
  });
});

describe("a start-page store whose files load with the account already known", () => {
  it.each([
    { shell: "the website, which says so only after that", website: true },
    { shell: "a shell that is not the website", website: false },
  ])("saves a new draft in $shell", async ({ website }) => {
    vi.resetModules();
    const { setWebApp } = await import("@/lib/mobile-app");
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: USER, userName: USER, email: "u@example.test" },
      contextMetadata: { userId: USER, username: USER },
    });
    const { useLandingDraftStore } =
      await import("@/stores/home/landing-draft-store");
    if (website) setWebApp(true);

    useLandingDraftStore.getState().createDraftWithId("one", null);
    useLandingDraftStore.getState().setDraftContent("one", doc("typed"), null);

    // The website saves one row per draft; every other shell keeps one record.
    const record = window.localStorage.getItem(NAME) ?? "";
    expect(storedText("one").includes("typed")).toBe(website);
    expect(record.includes("typed")).toBe(!website);
  });
});

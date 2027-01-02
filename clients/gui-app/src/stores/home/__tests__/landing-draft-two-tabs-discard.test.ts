import {
  USER,
  NAME,
  doc,
  type Tab,
  events,
  storage,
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
import { isLandingDraftRetirementKey } from "@/lib/drafts/landing-draft-retirement";
import { readLandingRetirementAt } from "@/lib/persist/legacy-landing-draft-retirements";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

describe("start-page drafts in two browser tabs", () => {
  it("prunes only old confirmed deletion marks when listing saved drafts", async () => {
    const a = await openTab(1);
    const old = storage.clock - 30 * 24 * 60 * 60 * 1_000 - 1;
    const receipts = new Map<string, string>();
    for (const id of ["old", "recent", "pending", "unconfirmed"]) {
      create(a, id, id);
      act(a, () => drafts(a).deleteDraft(id));
      const key = Object.keys(window.localStorage).find(
        (key) => isLandingDraftRetirementKey(key) && key.endsWith(`:${id}`),
      );
      if (key === undefined) throw new Error("missing retirement receipt");
      receipts.set(id, key);
      const receipt = readLandingRetirementAt(key);
      if (receipt === undefined)
        throw new Error("unreadable retirement receipt");
      if (id === "unconfirmed") window.localStorage.removeItem(key);
      else
        window.localStorage.setItem(
          key,
          JSON.stringify({
            ...receipt,
            pendingDelete: id === "pending",
            confirmedAt: id === "recent" ? storage.clock : old,
          }),
        );
    }

    const reloaded = await openTab(2);

    expect(drafts(reloaded).drafts).toEqual([]);
    expect(storedText("old")).toBe("");
    for (const id of ["recent", "pending", "unconfirmed"])
      expect(storedText(id)).toBe("null");
    expect(
      window.localStorage.getItem(receipts.get("old") ?? ""),
    ).not.toBeNull();
  });

  /**
   * Tab B's save of "newer in b" as a write that is still to land: tab A has
   * read the row without it.
   */
  async function saveInFlight() {
    const [a, b] = await twoTabs();
    const row = landingDraftRowKey(NAME, "one", false);
    const older = storedText("one");
    type(b, "one", "newer in b");
    const newer = storedText("one");
    window.localStorage.setItem(row, older);
    events.length = 0;
    const land = (text: string): void => {
      const before = storage.writer;
      storage.writer = 2;
      window.localStorage.setItem(row, text);
      storage.writer = before;
    };
    return { a, b, older, newer, land };
  }

  const textsIn = (tab: Tab): string[] =>
    drafts(tab).drafts.map((draft) => JSON.stringify(draft.content));

  it.each(["between its read and the end of the row", "just after it"])(
    "keeps a save of the other tab that lands %s when a tab discards the draft",
    async (when) => {
      const { a, b, newer, land } = await saveInFlight();
      if (when !== "just after it") storage.beforeWrite = () => land(newer);

      act(a, () => drafts(a).deleteDraft("one"));
      if (when === "just after it") land(newer);
      await deliver([a, b]);

      expect(textsIn(a)).toEqual([JSON.stringify(doc("newer in b"))]);
      expect(textsIn(b)).toEqual([JSON.stringify(doc("newer in b"))]);
    },
  );

  it("adds nothing for a late save of text the discarding tab knew", async () => {
    const { a, b, older, land } = await saveInFlight();

    act(a, () => drafts(a).deleteDraft("one"));
    land(older);
    await deliver([a, b]);

    expect(textsIn(a)).toEqual([]);
  });

  it("tells a tab that a draft it shows was ended by the other one", async () => {
    const [a, b] = await twoTabs();
    create(b, "two", "from b");
    await deliver([a, b]);
    const heard = vi.fn(() => draftOf(b, "two") === undefined);
    b.store.subscribeDraftEndedElsewhere(heard);

    act(a, () => drafts(a).deleteDraft("two"));
    await deliver([a, b]);

    // By the time it hears, the draft has left the tab.
    expect(heard).toHaveReturnedWith(true);
  });

  it("does not end the text the other tab typed when a tab closes its empty view", async () => {
    const a = await openTab(1);
    const b = await openTab(2);
    act(a, () => drafts(a).createDraftWithId("one", null));
    await deliver([a, b]);
    type(b, "one", "typed in b");

    // A has not heard of the text yet.
    act(a, () => drafts(a).closeDraft("one"));

    expect(storedText("one")).toContain("typed in b");
    await deliver([a, b]);
    expect(textOf(b, "one")).toContain("typed in b");
    expect(draftOf(b, "one")?.closed).toBe(false);
    expect(textOf(a, "one")).toContain("typed in b");
    expect(draftOf(a, "one")?.closedOnThisDevice).toBe(true);
  });

  it("keeps the text a tab never saw when it discards its older view", async () => {
    const [a, b] = await twoTabs();
    type(b, "one", "newer in b");

    act(a, () => drafts(a).deleteDraft("one"));
    await deliver([a, b]);

    for (const tab of [a, b]) {
      expect(draftOf(tab, "one")).toBeUndefined();
      const kept = drafts(tab).drafts;
      expect(kept).toHaveLength(1);
      expect(JSON.stringify(kept[0]?.content)).toContain("newer in b");
    }
    expect(storedText("one")).toBe("null");
  });
  it("is not brought back by a late save of the other tab", async () => {
    const [a, b] = await twoTabs();
    act(a, () => drafts(a).deleteDraft("one"));

    type(b, "one", "late save");
    await deliver([a, b]);

    expect(draftOf(a, "one")).toBeUndefined();
    expect(draftOf(b, "one")).toBeUndefined();
    expect(storedText("one")).toBe("null");
  });

  it("keeps unsaved typing under a new id when the other tab deletes the draft", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    storage.clock += 10;
    editor?.setSnapshot(doc("not saved yet"), null);

    act(a, () => drafts(a).deleteDraft("one"));
    await deliver([a, b]);

    const kept = drafts(b).drafts;
    expect(kept).toHaveLength(1);
    expect(kept[0]?.id).not.toBe("one");
    expect(JSON.stringify(kept[0]?.content)).toContain("not saved yet");
    expect(storedText("one")).toBe("null");
    expect(textOf(a, kept[0]?.id ?? "")).toContain("not saved yet");
  });

  it("does not open in the other tab a draft closed and opened again in one", async () => {
    const [a, b] = await twoTabs();

    storage.clock += 10;
    act(a, () => drafts(a).closeDraft("one"));
    await deliver([a, b]);
    storage.clock += 10;
    act(a, () => drafts(a).openDraft("one"));
    await deliver([a, b]);

    expect(draftOf(b, "one")?.closed).toBe(false);
    expect(b.store.readLandingDraftView().openDraftIds).toEqual([]);
  });

  it("keeps a marked draft out of the shared rows until the marker goes", async () => {
    const a = await openTab(1);
    create(a, "one", "first");
    const shared = landingDraftRowKey(NAME, "one", false);
    const deviceOnly = landingDraftRowKey(NAME, "one", true);

    storage.clock += 10;
    act(a, () =>
      drafts(a).setDraftIntro("one", {
        kind: "task",
        environment: {
          id: "personal",
          bucket: "personal",
          ownerId: null,
          hostId: null,
        },
        badgeColor: null,
        openedAt: 1,
        accountId: USER,
        hostId: null,
      }),
    );
    type(a, "one", "marked");
    expect(window.localStorage.getItem(shared)).toBeNull();
    expect(window.localStorage.getItem(deviceOnly)).toContain("marked");

    storage.clock += 10;
    act(a, () => drafts(a).setDraftIntro("one", null));
    expect(window.localStorage.getItem(shared)).toContain("marked");
    expect(window.localStorage.getItem(deviceOnly)).toBeNull();
  });
});

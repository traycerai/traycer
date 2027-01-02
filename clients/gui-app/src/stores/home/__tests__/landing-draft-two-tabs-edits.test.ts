import {
  NAME,
  HASH,
  doc,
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
import { describe, expect, it } from "vitest";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

describe("start-page drafts in two browser tabs", () => {
  it("keeps a draft made in one tab when the other edits another one", async () => {
    const a = await openTab(1);
    const b = await openTab(2);
    create(b, "two", "from b");
    create(a, "one", "from a");
    type(b, "two", "from b again");

    expect(storedText("one")).toContain("from a");
    expect(storedText("two")).toContain("from b again");

    await deliver([a, b]);
    expect(textOf(a, "two")).toContain("from b again");
    expect(textOf(b, "one")).toContain("from a");
  });

  it("opens a draft only in the tab that opened it", async () => {
    const [a, b] = await twoTabs();
    create(b, "two", "from b");
    await deliver([a, b]);

    expect(a.store.readLandingDraftView().openDraftIds).toEqual(["one"]);
    expect(b.store.readLandingDraftView().openDraftIds).toEqual(["two"]);
  });

  it("shows the other tab's edit in the open editor, then writes only its own next edit", async () => {
    const [a, b] = await twoTabs();
    create(b, "two", "from b");
    await deliver([a, b]);
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));

    type(a, "one", "from a again");
    await deliver([a, b]);
    expect(JSON.stringify(editor?.store.getState().content)).toContain(
      "from a again",
    );

    type(b, "two", "b again");
    expect(events.map(({ key }) => key)).toEqual([
      landingDraftRowKey(NAME, "two", false),
    ]);
  });

  it("writes nothing for a moved caret or a repeated event", async () => {
    const [a, b] = await twoTabs();

    act(a, () => drafts(a).setDraftSelection("one", { from: 1, to: 1 }));
    act(b, () =>
      b.emit(
        new StorageEvent("storage", {
          key: landingDraftRowKey(NAME, "one", false),
        }),
      ),
    );

    expect(events).toEqual([]);
  });

  it("ends with one text when both tabs save the same draft at the same moment", async () => {
    const [a, b] = await twoTabs();
    storage.clock += 10;
    act(a, () => drafts(a).setDraftContent("one", doc("same A"), null));
    act(b, () => drafts(b).setDraftContent("one", doc("same B"), null));

    await deliver([a, b]);

    expect(textOf(a, "one")).toBe(textOf(b, "one"));
    expect(storedText("one")).toContain(
      textOf(a, "one").includes("same A") ? "same A" : "same B",
    );
    expect(events).toEqual([]);
  });

  it("has the later tab write once more when storage ends with the older text", async () => {
    const [a, b] = await twoTabs();
    type(b, "one", "older");
    const older = storedText("one");
    type(a, "one", "later");
    // Both saved from the same read, and the older write landed last.
    act(b, () =>
      window.localStorage.setItem(
        landingDraftRowKey(NAME, "one", false),
        older,
      ),
    );

    await deliver([a, b]);

    expect(storedText("one")).toContain("later");
    expect(textOf(a, "one")).toContain("later");
    expect(textOf(b, "one")).toContain("later");
    expect(events).toEqual([]);
  });

  it("does not put old text back when a setting is changed on it", async () => {
    const [a, b] = await twoTabs();
    type(a, "one", "newer");

    storage.clock += 10;
    act(b, () => drafts(b).setDraftAccountFollowsDefault("one", false));
    expect(storedText("one")).toContain("newer");

    await deliver([a, b]);
    expect(textOf(b, "one")).toContain("newer");
    expect(textOf(a, "one")).toContain("newer");
  });

  it("brings a setting changed in one tab to the other", async () => {
    const [a, b] = await twoTabs();

    storage.clock += 10;
    act(a, () => drafts(a).setDraftAccountFollowsDefault("one", false));
    await deliver([a, b]);

    expect(draftOf(b, "one")?.accountFollowsDefault).toBe(false);
  });

  it("does not let an acknowledgement on its way cover the other tab's edit", async () => {
    const [a, b] = await twoTabs();
    const before = draftOf(b, "one")?.generation ?? 0;
    type(a, "one", "from a again");
    await deliver([a, b]);

    act(b, () =>
      b.store.landingDraftRememberSynced("one", 1, before, {
        ownerHostId: "host-1",
        numberedBy: undefined,
      }),
    );

    const draft = draftOf(b, "one");
    expect(draft?.generation).toBeGreaterThan(draft?.syncedGeneration ?? 0);
  });

  it("keeps typing that is not saved yet when the other tab's row arrives", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    type(a, "one", "from a");
    storage.clock += 10;
    editor?.setSnapshot(doc("typed in b"), null);

    await deliver([a, b]);

    expect(textOf(b, "one")).toContain("typed in b");
    expect(textOf(a, "one")).toContain("typed in b");
    expect(storedText("one")).toContain("typed in b");
  });

  it("takes a row in only after a send being prepared ends", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    const attempt = act(
      b,
      () =>
        editor?.startSubmission(
          {
            refKey: "",
            activeItemId: null,
            focusedRefKey: null,
            layoutRevision: "",
          },
          null,
        ) ?? null,
    );
    if (attempt === null) throw new Error("expected a send to start");

    type(a, "one", "while sending");
    await deliver([a, b]);
    expect(textOf(b, "one")).toContain("first");

    act(b, () => b.registry.draftRuntimeRegistry.complete(attempt));
    await Promise.resolve();
    expect(textOf(b, "one")).toContain("while sending");
    expect(events).toEqual([]);
  });
  it("takes in what it missed when the browser shows the page again", async () => {
    const [a, b] = await twoTabs();
    type(a, "one", "while b was away");
    events.length = 0;

    act(b, () =>
      b.emit(new PageTransitionEvent("pageshow", { persisted: true })),
    );

    expect(textOf(b, "one")).toContain("while b was away");
  });

  it("counts a picture that only a row not taken in yet names", async () => {
    const a = await openTab(1);
    const b = await openTab(2);
    act(a, () => drafts(a).createDraftWithId("one", null));
    act(a, () =>
      drafts(a).setDraftContent(
        "one",
        {
          type: "doc",
          content: [
            {
              type: "imageAttachment",
              attrs: {
                id: "img-1",
                hash: HASH,
                fileName: "shot.png",
                mimeType: "image/png",
                size: 1,
              },
            },
          ],
        },
        null,
      ),
    );

    const inUse = new Set<string>();
    b.images.addStoredImageHashes(inUse);

    expect(draftOf(b, "one")).toBeUndefined();
    expect(inUse).toContain(HASH);
  });
});

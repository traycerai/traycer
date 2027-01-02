import {
  USER,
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
import { describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import { SETTINGS } from "@/lib/bots-in-tasks/__tests__/first-send-test-support";
import { landingDraftRowKey } from "@/stores/home/landing-draft-rows";

describe("start-page drafts in two browser tabs", () => {
  it("keeps the other tab's text when a file upload ends here", async () => {
    const [a, b] = await twoTabs();
    const file = (uploadState: string | null): JsonContent => ({
      type: "fileAttachment",
      attrs: {
        id: "file-1",
        hash: HASH,
        fileName: "notes.pdf",
        mimeType: "application/pdf",
        size: 1,
        uploadState,
      },
    });
    storage.clock += 10;
    act(a, () =>
      drafts(a).setDraftContent(
        "one",
        { type: "doc", content: [file("pending")] },
        null,
      ),
    );
    const editor = act(a, () => a.registry.draftRuntimeRegistry.attach("one"));
    await deliver([a, b]);

    storage.clock += 10;
    act(b, () =>
      drafts(b).setDraftContent(
        "one",
        {
          type: "doc",
          content: [...(doc("typed in b").content ?? []), file("pending")],
        },
        null,
      ),
    );
    await deliver([a, b]);
    const shown = editor?.store.getState().content;
    expect(JSON.stringify(shown)).toContain("typed in b");

    // The upload ends: the editor rewrites the node in the text it now shows.
    storage.clock += 10;
    act(a, () => {
      editor?.setSnapshot(
        {
          type: "doc",
          content: (shown?.content ?? []).map((node) =>
            node.type === "fileAttachment" ? file(null) : node,
          ),
        },
        null,
      );
      editor?.flush();
    });
    await deliver([a, b]);

    for (const text of [
      textOf(a, "one"),
      textOf(b, "one"),
      storedText("one"),
    ]) {
      expect(text).toContain("typed in b");
      expect(text).not.toContain("pending");
    }
  });

  it("keeps each tab's Ultracode choice, and drops it when the agent changes", async () => {
    const [a, b] = await twoTabs();
    storage.clock += 10;
    act(a, () =>
      drafts(a).setDraftSettings("one", { ...SETTINGS, ultracode: true }),
    );
    await deliver([a, b]);

    type(b, "one", "from b");
    await deliver([a, b]);
    expect(textOf(a, "one")).toContain("from b");
    expect(draftOf(a, "one")?.settings?.ultracode).toBe(true);
    expect(storedText("one")).not.toContain("ultracode");

    storage.clock += 10;
    act(b, () =>
      drafts(b).setDraftSettings("one", { ...SETTINGS, harnessId: "codex" }),
    );
    await deliver([a, b]);
    expect(draftOf(a, "one")?.settings).toMatchObject({
      harnessId: "codex",
      ultracode: false,
    });
  });

  it.each([
    ["keeps it and puts the row back", true],
    ["drops it", false],
  ])(
    "when the other tab's computer no longer lists a draft, a tab that has it open or not %s",
    async (_what, open) => {
      const [a, b] = await twoTabs();
      act(a, () =>
        a.store.useLandingDraftStore.setState((state) => ({
          drafts: state.drafts.map((draft) => ({
            ...draft,
            adoption: { state: "adopted", hostId: "host-1" },
            syncedGeneration: draft.generation,
          })),
        })),
      );
      await deliver([a, b]);
      if (!open) act(a, () => a.store.restoreLandingDraftView(null));

      act(b, () => drafts(b).dropLocalMirror("one"));
      await deliver([a, b]);

      expect(draftOf(a, "one") !== undefined).toBe(open);
      expect(storedText("one") !== "").toBe(open);
    },
  );

  it("lets later typing here win over a row time from a clock that is ahead", async () => {
    const [a, b] = await twoTabs();
    act(a, () =>
      a.store.useLandingDraftStore.setState((state) => ({
        drafts: state.drafts.map((draft) => ({
          ...draft,
          content: doc("from a fast clock"),
          lastTouchedAt: storage.clock + 300_000,
        })),
      })),
    );

    type(b, "one", "typed later");
    await deliver([a, b]);

    expect(textOf(a, "one")).toContain("typed later");
    expect(storedText("one")).toContain("typed later");
  });

  it.each([
    ["sends it once", false, 1],
    ["sends nothing once it was acknowledged", true, 0],
  ])(
    "after 5 seconds a tab that took an unsent edit in %s",
    async (_what, acknowledged, sends) => {
      const [a, b] = await twoTabs();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const sent = vi.fn<(draftId: string) => void>();
      b.edits.setDraftLocalEditListener(sent);
      type(a, "one", "unsent");
      await deliver([a, b]);
      expect(sent).not.toHaveBeenCalled();

      if (acknowledged) {
        const generation = draftOf(b, "one")?.generation ?? 0;
        act(b, () =>
          b.store.landingDraftRememberSynced("one", 1, generation, {
            ownerHostId: "host-1",
            numberedBy: undefined,
          }),
        );
      }
      vi.advanceTimersByTime(5_000);

      expect(sent).toHaveBeenCalledTimes(sends);
    },
  );

  it("keeps text that a full storage refused when the other tab's older row arrives", async () => {
    const [a, b] = await twoTabs();
    type(b, "one", "older, from b");
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    type(a, "one", "newer, only here");
    full.mockRestore();
    expect(storedText("one")).toContain("older, from b");

    await deliver([a, b]);

    expect(textOf(a, "one")).toContain("newer, only here");
  });

  it("saves text later that a full storage refused to take back from an older row", async () => {
    const [a, b] = await twoTabs();
    const key = landingDraftRowKey(NAME, "one", false);
    const older = storedText("one");
    create(a, "two", "another draft");
    type(a, "one", "newer, from a");
    await deliver([a, b]);
    window.localStorage.setItem(key, older);
    events.length = 0;
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    act(a, () => a.emit(new StorageEvent("storage", { key, newValue: older })));
    full.mockRestore();
    expect(storedText("one")).toBe(older);

    type(a, "two", "a change");

    expect(storedText("one")).toContain("newer, from a");
  });

  it("restores which drafts are open without saving, so a full storage cannot fail it", async () => {
    const [a] = await twoTabs();
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("quota", "QuotaExceededError");
      });
    type(a, "one", "refused");
    write.mockClear();

    act(a, () => a.store.restoreLandingDraftView({ openDraftIds: [] }));

    expect(write).not.toHaveBeenCalled();

    expect(a.store.readLandingDraftView().openDraftIds).toEqual([]);
  });

  it("opens the same draft again when the account is gone for a moment", async () => {
    const [a] = await twoTabs();
    const view = a.store.readLandingDraftView();

    act(a, () =>
      a.auth.useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      }),
    );
    expect(drafts(a).drafts).toEqual([]);
    act(a, () =>
      a.auth.useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: USER, username: USER },
      }),
    );

    expect(a.store.readLandingDraftView()).toEqual(view);
  });

  it("does not flush queued text through another tab's clear before hearing its events", async () => {
    const [a, b] = await twoTabs();
    const editor = act(b, () => b.registry.draftRuntimeRegistry.attach("one"));
    if (editor === null) throw new Error("expected the draft editor");
    editor.setSnapshot(doc("queued before clear"), null);

    act(a, () => {
      window.localStorage.setItem(phoneDraftLifetimeKey, "clearing:next");
      window.localStorage.removeItem(landingDraftRowKey(NAME, "one", false));
      window.localStorage.setItem(phoneDraftLifetimeKey, "next");
    });
    act(b, () => b.registry.draftRuntimeRegistry.flush("one"));
    await deliver([a, b]);

    const reloaded = await openTab(3);
    expect(drafts(reloaded).drafts).toEqual([]);
    expect(storedText("one")).toBe("");
  });
});

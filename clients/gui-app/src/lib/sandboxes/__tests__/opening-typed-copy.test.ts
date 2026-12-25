/**
 * The closed Start-page draft that keeps what is typed while a first message
 * waits for its computer: when it is written, what survives, whose it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentDraftOwner } from "@/lib/persist/draft-owner";
import { landingDraftKey } from "@/lib/persist/keys";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { saveBeforeQuit } from "@/lib/windows/window-going";
import {
  isOpenLandingDraft,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { openingsWithTypedText } from "@/stores/sandboxes/opening-send-store";
import {
  COPY_WAIT_MS,
  EMPTY_BOX,
  KINDS,
  MESSAGE,
  USER_ID,
  closeWindow,
  copyWaitOver,
  doc,
  mountCopies,
  onlyCopy,
  otherDrafts,
  otherTexts,
  refuseWrites,
  reloadWith,
  signIn,
  startWindow,
  storageNow,
  unmountCopies,
  unmountOpenings,
} from "./opening-typed-copy.fixture";

const TYPED = doc("and then the tests");
const LONGER = doc("and then the tests too");

beforeEach(startWindow);

afterEach(() => {
  vi.restoreAllMocks();
  closeWindow();
});

describe.each(KINDS)("text typed for $name", (kind) => {
  it("has one closed draft that follows the box, and none once it is empty", async () => {
    kind.send();
    kind.type(doc("and"));
    vi.advanceTimersByTime(COPY_WAIT_MS - 1);
    kind.type(TYPED);
    vi.advanceTimersByTime(COPY_WAIT_MS - 1);
    expect(otherDrafts()).toEqual([]);

    vi.advanceTimersByTime(1);

    const copy = onlyCopy();
    expect(copy.content).toEqual(TYPED);
    expect(copy.settings).toEqual(PICKED_SETTINGS);
    expect(isOpenLandingDraft(copy)).toBe(false);

    kind.type(LONGER);
    await copyWaitOver();
    expect(onlyCopy()).toMatchObject({ id: copy.id, content: LONGER });

    kind.type(EMPTY_BOX);
    await copyWaitOver();
    expect(otherDrafts()).toEqual([]);
  });

  it.each([
    {
      account: "no chosen account",
      press: () => kind.sendOnDefaultAccount(),
      followsDefault: true,
    },
    {
      account: "a chosen account",
      press: () => kind.send(),
      followsDefault: false,
    },
  ])(
    "has a draft that follows the default account only if sent with no chosen one: $account",
    async ({ press, followsDefault }) => {
      press();
      kind.type(TYPED);

      await copyWaitOver();

      expect(onlyCopy().accountFollowsDefault).toBe(followsDefault);
    },
  );

  it.each<{ way: string; go: () => void | Promise<void> }>([
    { way: "the wait is over", go: copyWaitOver },
    {
      way: "the page goes before that",
      go: () => {
        window.dispatchEvent(new Event("pagehide"));
      },
    },
    { way: "the app quits before that", go: saveBeforeQuit },
    { way: "the driver unmounts before that", go: unmountCopies },
  ])("is in Drafts after a reload once $way", async ({ go }) => {
    kind.send();
    kind.type(TYPED);

    await Promise.resolve(go());
    await reloadWith(storageNow());

    expect(otherTexts()).toEqual([TYPED]);
    expect(isOpenLandingDraft(onlyCopy())).toBe(false);
  });

  it.each([
    { next: "nobody", userId: null },
    { next: "another account", userId: "user-2" },
  ])(
    "stays its account's draft, and writes nothing more, once $next is signed in",
    async ({ userId }) => {
      kind.send();
      kind.type(TYPED);
      await copyWaitOver();
      kind.type(LONGER);

      signIn(userId);
      // The save itself is the first to see the change.
      window.dispatchEvent(new Event("pagehide"));
      expect(kind.isOpen()).toBe(false);
      const saved = storageNow();
      await vi.advanceTimersByTimeAsync(10 * COPY_WAIT_MS);

      expect(storageNow()).toEqual(saved);
      expect(useLandingDraftStore.getState().drafts).toEqual([]);

      signIn(USER_ID);
      currentDraftOwner();
      expect(otherTexts()).toEqual([TYPED]);
    },
  );

  it("is not written to the next account's drafts as the driver unmounts", async () => {
    kind.send();
    kind.type(TYPED);

    // In the order of the driver's effects: nothing drops the opening now.
    unmountOpenings();
    signIn("user-2");
    unmountCopies();
    await vi.advanceTimersByTimeAsync(COPY_WAIT_MS);

    expect(useLandingDraftStore.getState().drafts).toEqual([]);
    expect(
      storageNow().filter(([, value]) => value.includes("and then the tests")),
    ).toEqual([]);
  });

  it("counts as unsaved work until its draft is saved, and again after the next key", async () => {
    const unsaved = [{ id: kind.unsavedId, content: MESSAGE }];
    kind.send();
    kind.type(TYPED);
    expect(openingsWithTypedText()).toEqual(unsaved);

    await copyWaitOver();
    expect(openingsWithTypedText()).toEqual([]);

    kind.type(LONGER);
    expect(openingsWithTypedText()).toEqual(unsaved);
  });

  it("still counts as unsaved work while storage refuses its draft", async () => {
    kind.send();
    refuseWrites((key) => key.startsWith(landingDraftKey(USER_ID)));
    kind.type(TYPED);

    await copyWaitOver();

    expect(otherTexts()).toEqual([TYPED]);
    expect(openingsWithTypedText()).toHaveLength(1);
  });

  it("keeps the same draft when the driver unmounts and mounts again", async () => {
    kind.send();
    kind.type(TYPED);
    await copyWaitOver();
    const { id } = onlyCopy();

    unmountCopies();
    mountCopies();
    kind.type(LONGER);
    await copyWaitOver();

    expect(onlyCopy()).toMatchObject({ id, content: LONGER });
  });

  describe.each([
    {
      did: "opened",
      act: (id: string) => useLandingDraftStore.getState().openDraft(id),
      theirs: [TYPED],
    },
    {
      did: "changed",
      act: (id: string) =>
        useLandingDraftStore
          .getState()
          .setDraftContent(id, doc("my own words"), null),
      theirs: [doc("my own words")],
    },
    {
      did: "deleted",
      act: (id: string) => useLandingDraftStore.getState().deleteDraft(id),
      theirs: [],
    },
  ])("whose draft the person $did", ({ act, theirs }) => {
    it("gets a new draft for what is typed next, and a delivery takes only that one", async () => {
      kind.send();
      kind.type(TYPED);
      await copyWaitOver();
      const { id } = onlyCopy();
      act(id);

      kind.type(LONGER);
      await copyWaitOver();

      const isTheirs = (draft: { readonly id: string }) => draft.id === id;
      expect(
        otherDrafts()
          .filter(isTheirs)
          .map(({ content }) => content),
      ).toEqual(theirs);
      expect(
        otherDrafts()
          .filter((draft) => !isTheirs(draft))
          .map(({ content }) => content),
      ).toEqual([LONGER]);

      kind.deliver();

      expect(kind.chatDraft()).toEqual(LONGER);
      expect(otherTexts()).toEqual(theirs);
    });

    it("is left alone by a delivery with nothing typed since", async () => {
      kind.send();
      kind.type(TYPED);
      await copyWaitOver();
      act(onlyCopy().id);

      kind.deliver();

      expect(kind.chatDraft()).toEqual(TYPED);
      expect(otherTexts()).toEqual(theirs);
    });
  });
});

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { heldComposerDraftKeyPrefix } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerDraftIsDirty,
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  awaitComposerAccess,
  changeHeldComposerDraft,
  hasHeldComposerWriting,
  heldComposerDraft,
  holdComposerDraft,
  holdComposerSelection,
  openHeldComposerDraft,
  storeHeldComposerDraft,
} from "@/stores/composer/held-composer-draft";

const CHAT = epic1Chat("chat-1");
const HOST = "host-1";

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: userId },
    profile: { userId, userName: userId, email: "person@example.test" },
  });
}

/** What an earlier run of the app left on this device, at `heldAt`. */
function leaveBehind(run: string, text: string, heldAt: number): string {
  const key = `${heldComposerDraftKeyPrefix("account-1", CHAT)}${run}`;
  window.localStorage.setItem(
    key,
    JSON.stringify({
      content: typed(text),
      selection: { from: 2, to: 2 },
      from: typed("saved"),
      heldAt,
    }),
  );
  return key;
}

const saveDraft = (text: string): void =>
  useComposerDraftStore.getState().setSnapshot(CHAT, typed(text), null);
const draft = () => readComposerDraftSnapshot(CHAT);

beforeEach(() => signIn("account-1"));
afterEach(() => {
  vi.restoreAllMocks();
  signIn("account-1");
  storeHeldComposerDraft(CHAT, HOST);
  useComposerDraftStore.setState({ drafts: {} });
  window.localStorage.clear();
});

it("starts the next box from what an earlier run left, with its caret, and stores it as an edit of the draft", () => {
  saveDraft("saved");
  const { draftId } = draft();
  const key = leaveBehind("before", "saved, and more", 1);

  expect(openHeldComposerDraft(CHAT)).toMatchObject({
    content: typed("saved, and more"),
    selection: { from: 2, to: 2 },
  });
  expect(window.localStorage.getItem(key)).toBeNull();
  expect(draft().content).toEqual(typed("saved"));

  expect(storeHeldComposerDraft(CHAT, HOST)).toBe(true);
  expect(draft()).toMatchObject({
    content: typed("saved, and more"),
    selection: { from: 2, to: 2 },
    draftId,
    supersedes: null,
  });
  expect(openHeldComposerDraft(CHAT)).toBeNull();
});

it("joins what two windows left, in the order it was written, and passes over what cannot be read", () => {
  leaveBehind("second", "written second", 2);
  leaveBehind("first", "written first", 1);
  const broken = `${heldComposerDraftKeyPrefix("account-1", CHAT)}broken`;
  window.localStorage.setItem(broken, "{");

  expect(openHeldComposerDraft(CHAT)?.content.content).toEqual([
    ...(typed("written first").content ?? []),
    ...(typed("written second").content ?? []),
  ]);
});

async function reopenAfterReload() {
  vi.resetModules();
  const fresh = await import("@/stores/composer/held-composer-draft");
  const { useAuthStore: auth } = await import("@/stores/auth/auth-store");
  auth.setState({
    contextMetadata: { userId: "account-1", username: "account-1" },
  });
  return fresh.openHeldComposerDraft(CHAT);
}

function refuseWrite(): void {
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
}

it("keeps another window's text durable when writing the merged replacement fails", async () => {
  const key = leaveBehind("other-window", "unsent words", 1);
  const original = window.localStorage.getItem(key);
  refuseWrite();
  expect(openHeldComposerDraft(CHAT)?.content).toEqual(typed("unsent words"));

  expect.soft(window.localStorage.getItem(key)).toBe(original);
  expect((await reopenAfterReload())?.content).toEqual(typed("unsent words"));
});

it("stores only current sources alongside local writing after repeated takeover failures", () => {
  saveDraft("changed");
  holdComposerDraft(
    CHAT,
    { content: typed("mine"), selection: null },
    typed("saved"),
  );
  const first = leaveBehind("first", "one", 1);
  const second = leaveBehind("second", "two", 2);
  refuseWrite();
  expect(openHeldComposerDraft(CHAT)?.content.content).toEqual([
    ...(typed("one").content ?? []),
    ...(typed("two").content ?? []),
    ...(typed("mine").content ?? []),
  ]);
  holdComposerSelection(CHAT, { from: 1, to: 1 });
  localStorage.removeItem(first);
  leaveBehind("second", "edited elsewhere", 2);
  refuseWrite();
  openHeldComposerDraft(CHAT);
  leaveBehind("second", "newer still", 3);
  const updated = localStorage.getItem(second);
  expect(storeHeldComposerDraft(CHAT, HOST)).toBe(false);
  expect(draft().content.content).toEqual([
    ...(typed("changed").content ?? []),
    ...(typed("edited elsewhere").content ?? []),
    ...(typed("mine").content ?? []),
  ]);
  expect(localStorage.getItem(second)).toBe(updated);
  expect(heldComposerDraft(CHAT)).toBeNull();
});

it("counts only actual writing on close and keeps an edit when its own write also fails", () => {
  const key = leaveBehind("writer", "other", 1);
  refuseWrite();
  openHeldComposerDraft(CHAT);
  localStorage.removeItem(key);
  expect(hasHeldComposerWriting(CHAT)).toBe(false);

  refuseWrite();
  holdComposerDraft(
    CHAT,
    { content: typed("my edit"), selection: null },
    typed("saved"),
  );
  expect(hasHeldComposerWriting(CHAT)).toBe(true);
  openHeldComposerDraft(CHAT);
  storeHeldComposerDraft(CHAT, HOST);
  expect(draft().content).toEqual(typed("my edit"));
});

it("retains held text when its replacement write throws", () => {
  holdComposerDraft(
    CHAT,
    { content: typed("held words"), selection: null },
    typed("saved"),
  );
  const write = vi
    .spyOn(useComposerDraftStore.getState(), "setSnapshot")
    .mockImplementationOnce(() => {
      throw new Error("write failed");
    });
  try {
    expect(() => storeHeldComposerDraft(CHAT, HOST)).toThrow("write failed");
  } finally {
    write.mockRestore();
  }
  expect(heldComposerDraft(CHAT)?.content).toEqual(typed("held words"));
});

it("is the text of the account that wrote it", () => {
  holdComposerDraft(CHAT, { content: typed("mine"), selection: null }, {});
  signIn("account-2");
  expect(heldComposerDraft(CHAT)).toBeNull();
  expect(openHeldComposerDraft(CHAT)).toBeNull();
  signIn("account-1");
  expect(heldComposerDraft(CHAT)?.content).toEqual(typed("mine"));
});

it("leaves the draft as it is where the writing was undone", () => {
  saveDraft("saved");
  const before = draft();
  holdComposerDraft(
    CHAT,
    { content: typed("saved"), selection: null },
    before.content,
  );
  expect(storeHeldComposerDraft(CHAT, HOST)).toBe(false);
  expect(draft()).toBe(before);
});

it("takes the draft of another computer over, as its first edit does", () => {
  saveDraft("saved");
  const foreign = draft();
  useComposerDraftStore.setState((state) => ({
    drafts: Object.fromEntries(
      Object.entries(state.drafts).map(([key, row]) => [
        key,
        row && { ...row, ownerHostId: "host-2" },
      ]),
    ),
  }));
  holdComposerDraft(
    CHAT,
    { content: typed("saved, and more"), selection: null },
    foreign.content,
  );
  storeHeldComposerDraft(CHAT, HOST);
  expect(draft().supersedes).toBe(foreign.draftId);
  expect(draft().content).toEqual(typed("saved, and more"));
  expect(composerDraftIsDirty(draft().draftId ?? "")).toBe(true);
});

it("is changed from outside its box only while a box of the chat waits", () => {
  const change = () => typed("quoted");
  expect(changeHeldComposerDraft(CHAT, change)).toBe(false);
  const stops = [awaitComposerAccess(CHAT), awaitComposerAccess(CHAT)];
  stops[0]();
  expect(changeHeldComposerDraft(CHAT, change)).toBe(true);
  expect(heldComposerDraft(CHAT)).toMatchObject({
    content: typed("quoted"),
    replacements: 1,
  });
  stops[1]();
  expect(changeHeldComposerDraft(CHAT, change)).toBe(false);
});

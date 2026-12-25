import type { JsonContent } from "@traycer/protocol/common/registry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { toContent } from "../document";
import { chatKey, draftPort, landingDraftKey } from "../draft-port";
import { Field, settleAttachment } from "../field";
import { plain } from "./fixtures";

// The stores persist to `localStorage`, which the app installs at start.
vi.hoisted(() => {
  const kept = new Map<string, string>();
  const localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
    clear: () => kept.clear(),
  };
  const window = Object.assign(new EventTarget(), { localStorage });
  Object.assign(globalThis, { localStorage, window });
});

const CHAT = chatKey("task-1", "chat-1");
let unmounts: (() => void)[];

beforeEach(() => {
  vi.useFakeTimers();
  unmounts = [];
});
afterEach(() => {
  for (const unmount of unmounts) unmount();
  vi.useRealTimers();
  localStorage.clear();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
  useLandingDraftStore.setState(useLandingDraftStore.getInitialState());
});

function mounted(key: string): Field {
  const field = new Field(key, draftPort(key));
  unmounts.push(field.mount());
  return field;
}

function stored(key: string): JsonContent {
  return draftPort(key).read();
}

function says(text: string): JsonContent {
  return toContent(plain(text));
}

describe("saving", () => {
  it("saves 300 ms after typing stops", () => {
    const field = mounted(CHAT);
    const before = stored(CHAT);
    field.type("h");
    vi.advanceTimersByTime(299);
    field.type("hi");
    vi.advanceTimersByTime(299);
    expect(stored(CHAT)).toEqual(before);
    vi.advanceTimersByTime(1);
    expect(stored(CHAT)).toEqual(says("hi"));
  });

  it("saves at once on flush", () => {
    const field = mounted(CHAT);
    field.type("hi");
    field.flush();
    expect(stored(CHAT)).toEqual(says("hi"));
  });

  it("empties the stored draft on clear, and nothing waiting returns it", () => {
    const field = mounted(CHAT);
    const empty = stored(CHAT);
    field.type("sent");
    field.flush();
    field.type("sent!");
    field.clear();
    vi.advanceTimersByTime(300);
    expect(field.read().text).toBe("");
    expect(stored(CHAT)).toEqual(empty);
  });
});

describe("a draft replaced in the store", () => {
  it("reaches an open chat field and is not overwritten by older typing", () => {
    const field = mounted(CHAT);
    field.type("old words");
    useComposerDraftStore
      .getState()
      .replaceDraft(
        { epicId: "task-1", chatId: "chat-1" },
        says("from the queue"),
        null,
      );
    expect(field.read().text).toBe("from the queue");
    vi.advanceTimersByTime(300);
    expect(stored(CHAT)).toEqual(says("from the queue"));
  });

  it("reaches an open new-task field", () => {
    const id = useLandingDraftStore.getState().createDraft(null);
    const field = mounted(landingDraftKey(id));
    useLandingDraftStore
      .getState()
      .setDraftContent(id, says("from elsewhere"), null);
    expect(field.read().text).toBe("from elsewhere");
  });
});

describe("a closed menu", () => {
  it("stays closed until another word opens one", () => {
    const field = mounted(CHAT);
    field.type("@a");
    expect(field.trigger()).toMatchObject({ start: 0, query: "a" });
    field.closeMenu();
    expect(field.trigger()).toBeNull();
    field.type("@ab");
    expect(field.trigger()).toBeNull();
    field.type("@ab\n@c");
    expect(field.trigger()).toMatchObject({ start: 4, query: "c" });
  });
});

describe("editing a message", () => {
  /** Opens `text` for editing, as a sent message with nothing but words. */
  function edit(field: Field, text: string) {
    field.borrow(says(text), says(text), false);
  }

  it("never writes the stored draft, and gives it back", () => {
    const field = mounted(CHAT);
    field.type("draft");
    field.flush();
    edit(field, "sent");
    field.type("sent, edited");
    vi.advanceTimersByTime(300);
    field.flush();
    expect(stored(CHAT)).toEqual(says("draft"));
    field.giveBack();
    expect(field.read().text).toBe("draft");
  });

  it("keeps the stored draft when the edit is sent", () => {
    const field = mounted(CHAT);
    field.type("draft");
    field.flush();
    edit(field, "sent");
    field.clear();
    expect(stored(CHAT)).toEqual(says("draft"));
    expect(field.read().text).toBe("draft");
  });

  it("saves words still waiting to be saved before showing the message", () => {
    const field = mounted(CHAT);
    field.type("just typed");
    edit(field, "sent");
    expect(stored(CHAT)).toEqual(says("just typed"));
  });

  it.each([
    ["an empty draft", "", "edited"],
    ["a draft, below them", "draft", "edited\n\ndraft"],
  ])("keeps the edited words over %s", (_which, draft, kept) => {
    const field = mounted(CHAT);
    field.type(draft);
    field.flush();
    edit(field, "sent");
    field.type("edited");
    field.keepBorrowed();
    expect(field.read().text).toBe(kept);
    expect(stored(CHAT)).toEqual(says(kept));
  });

  it("settles an upload of the stored draft meanwhile", () => {
    const field = mounted(CHAT);
    field.attach({
      type: "fileAttachment",
      attrs: { id: "file-1", fileName: "notes.txt", uploadState: "pending" },
    });
    edit(field, "sent");
    settleAttachment(CHAT, "file-1", { kind: "stored" });
    field.giveBack();
    expect(field.read().attachments).toMatchObject([
      { attrs: { id: "file-1", uploadState: null } },
    ]);
  });

  it("names the pictures the message already had, not one added since", () => {
    const picture = (id: string, hash: string): JsonContent => ({
      type: "imageAttachment",
      attrs: { id, hash, fileName: id + ".png" },
    });
    const original = toContent({
      ...plain("sent"),
      attachments: [picture("image-1", "a".repeat(64))],
    });
    const field = mounted(CHAT);
    field.borrow(original, original, true);
    field.attach(picture("image-2", "b".repeat(64)));
    expect([...field.keptImages]).toEqual(["a".repeat(64)]);
  });
});

/**
 * The website with a full Local Storage: words that were not saved stay with
 * the person who typed them, and an older saved copy never beats a computer's.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { setWebApp } from "@/lib/mobile-app";
import { phoneDraftLifetimeKey } from "@/lib/persist/phone-draft-lifetime";
import {
  interviewDraftRememberSynced,
  readInterviewDraftSnapshot,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  type LandingDraftDurability,
} from "@/stores/home/landing-draft-store";
import {
  connect,
  drafts,
  FILLER,
  fillStorage,
  notice,
  reset,
  signIn,
  stored,
  textOf,
  type,
  USER,
} from "./full-storage.fixture";

beforeEach(() => {
  installFreshIndexedDb();
  setWebApp(true);
  reset();
  signIn(USER);
});

afterEach(() => {
  reset();
  setWebApp(false);
});

const chat = epic1Chat("chat-1");
const answer = (otherText: string) => ({
  pageIndex: 0,
  answers: [{ selected: [], otherText, otherSelected: true }],
});
const answerNow = () =>
  readInterviewDraftSnapshot(chat, "question")?.answers[0]?.otherText;

function leaveThePage(): boolean {
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  return !leaving.defaultPrevented;
}

/** Start-page words and an answer that storage refuses. */
function typeWhileFull(): void {
  drafts().createDraftWithId("one", null);
  type("one", "before");
  useInterviewDraftStore
    .getState()
    .saveDraft(chat, "question", answer("before"));
  fillStorage();
  type("one", "start page words that do not fit");
  useInterviewDraftStore
    .getState()
    .saveDraft(chat, "question", answer("an answer that does not fit"));
  expect(notice()).toBeDefined();
}

it("shows and asks the next person nothing, and has the start-page words when their writer is back", () => {
  typeWhileFull();

  signIn("somebody-else");

  expect(notice()).toBeUndefined();
  expect(leaveThePage()).toBe(true);
  expect(textOf("one")).toBeUndefined();
  expect(answerNow()).toBeUndefined();

  signIn(USER);
  expect(textOf("one")).toContain("start page words that do not fit");
  expect(notice()).toBeDefined();
});

it.each([
  ["while they are signed in", USER],
  ["after they signed out", null],
])(
  "writes nothing back after a clear of the local data %s",
  (_name, person) => {
    typeWhileFull();
    signIn(person);
    window.localStorage.clear();
    const newValue = crypto.randomUUID();
    window.localStorage.setItem(phoneDraftLifetimeKey, newValue);
    window.dispatchEvent(
      new StorageEvent("storage", { key: phoneDraftLifetimeKey, newValue }),
    );

    expect(notice()).toBeUndefined();
    expect(leaveThePage()).toBe(true);
    signIn(null);
    signIn(USER);
    expect(textOf("one")).toBeUndefined();
    expect(answerNow()).toBeUndefined();
    expect(JSON.stringify({ ...window.localStorage })).not.toContain("not fit");
  },
);

it("leaves the draft and the answer that another tab saved meanwhile", () => {
  typeWhileFull();
  window.localStorage.removeItem(FILLER);
  const saved = Object.keys(window.localStorage)
    .filter((name) => name.endsWith(":one") || name.endsWith("question"))
    .map((key) => {
      const row: unknown = JSON.parse(window.localStorage.getItem(key) ?? "");
      if (typeof row !== "object") throw new Error("not a saved draft");
      const text = JSON.stringify({
        ...row,
        lastTouchedAt: Date.now() + 1_000,
        ofAnotherTab: true,
      });
      window.localStorage.setItem(key, text);
      return { key, text };
    });
  expect(saved).toHaveLength(2);
  fillStorage();

  const held = readInterviewDraftSnapshot(chat, "question");
  if (held === null) throw new Error("the answer is gone");
  interviewDraftRememberSynced(held.draftId, 1, held.generation, undefined);
  window.localStorage.removeItem(FILLER);
  leaveThePage();
  signIn(null);

  for (const { key, text } of saved)
    expect(window.localStorage.getItem(key)).toBe(text);
});

it("shows the computer's later text after a reload when not one more byte fitted", async () => {
  drafts().createDraftWithId("one", null);
  type("one", "first line");
  fillStorage();
  const { computer, session, disconnect } = await connect(new Map());
  type("one", "first line and a second one");
  await session.flush(["one"]);
  expect(notice()).toBeUndefined();
  disconnect();
  signIn(null);
  signIn(USER);
  expect(textOf("one")).toBeUndefined();

  const again = await connect(computer.rows);
  await again.session.flush(drafts().drafts.map(({ id }) => id));

  expect(textOf("one")).toContain("and a second one");
  expect(JSON.stringify([...again.computer.rows.values()])).toContain(
    "and a second one",
  );
  expect(drafts().drafts).toHaveLength(1);
});

function install(id: string, durability: LandingDraftDurability): boolean {
  return drafts().installLandingDraft({
    id,
    content: typed(`${id} words`),
    selection: null,
    lastTouchedAt: 1,
    settings: null,
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability,
  });
}

it("saves, installs and copies other drafts while one is too large", () => {
  drafts().createDraftWithId("huge", null);
  type("huge", "a line of a log. ".repeat(353_000));

  expect(install("small", "saved")).toBe(true);
  expect(stored("small")).toContain("small words");
  expect(drafts().forkDraft({ preserve: "small" }, "copy")).toBe(true);
  expect(stored("copy")).toContain("small words");
});

it("refuses an install that must be saved, and sends one that need not be to the computer", async () => {
  const { computer, session } = await connect(new Map());
  fillStorage();

  expect(install("must-be-saved", "saved")).toBe(false);
  expect(textOf("must-be-saved")).toBeUndefined();
  expect(notice()).toBeUndefined();

  expect(install("undone", "in-memory")).toBe(true);
  expect(textOf("undone")).toContain("undone words");
  expect(notice()).toBeDefined();
  await session.flush(["undone"]);
  expect(JSON.stringify(computer.rows.get("undone"))).toContain("undone words");
  expect(notice()).toBeUndefined();
});

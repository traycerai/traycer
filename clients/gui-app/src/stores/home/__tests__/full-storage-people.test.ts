/**
 * The website with a full Local Storage: words that were not saved stay with
 * the person who typed them, and an older saved copy never beats a computer's.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { typed } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { setWebApp } from "@/lib/mobile-app";
import {
  discardLeavingDrafts,
  leavingDraftsSettled,
  readLeavingDrafts,
} from "@/lib/persist/draft-owner";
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

const boxes = () => JSON.stringify(readLeavingDrafts().boxes);

async function settled(leaving: Promise<void>): Promise<boolean> {
  const waits = Symbol("waits");
  const first = await Promise.race([
    leaving,
    new Promise((resolve) => setTimeout(() => resolve(waits), 20)),
  ]);
  return first !== waits;
}

it("shows and asks the next person nothing, and has the words when their writer is back", () => {
  typeWhileFull();

  signIn("somebody-else");

  expect(notice()).toBeUndefined();
  expect(leaveThePage()).toBe(true);
  expect(textOf("one")).toBeUndefined();
  expect(answerNow()).toBeUndefined();

  signIn(USER);
  expect(textOf("one")).toContain("start page words that do not fit");
  expect(answerNow()).toBe("an answer that does not fit");
  expect(notice()).toBeDefined();
});

it("holds the page a person leaves through until their words are saved", async () => {
  typeWhileFull();
  signIn(null);

  expect(readLeavingDrafts().state).toBe("refused");
  expect(boxes()).toContain("start page words that do not fit");
  expect(boxes()).toContain("an answer that does not fit");
  const leaving = leavingDraftsSettled();
  expect(await settled(leaving)).toBe(false);

  window.localStorage.removeItem(FILLER);
  await leavingDraftsSettled();
  await leaving;

  expect(readLeavingDrafts().state).toBe("none");
  expect(leaveThePage()).toBe(true);
  expect(stored("one")).toContain("start page words that do not fit");
  signIn(USER);
  expect(answerNow()).toBe("an answer that does not fit");
});

it("lets the person leave without the words, and keeps what was saved before", async () => {
  typeWhileFull();
  signIn(null);
  const leaving = leavingDraftsSettled();

  discardLeavingDrafts();
  await leaving;

  expect(leaveThePage()).toBe(true);
  expect(stored("one")).toContain("before");
});

it("does not write over what another tab saved after the person left", () => {
  typeWhileFull();
  signIn(null);
  window.localStorage.removeItem(FILLER);
  const key = Object.keys(window.localStorage).find((name) =>
    name.endsWith(":one"),
  );
  if (key === undefined) throw new Error("the draft has no row");
  window.localStorage.setItem(key, "a later save of another tab");

  void leavingDraftsSettled();

  expect(window.localStorage.getItem(key)).toBe("a later save of another tab");
  expect(boxes()).toContain("start page words that do not fit");
});

it.each([
  ["while they are signed in", USER],
  ["on the page they leave through", null],
])("ends with a clear of the local data %s", (_name, person) => {
  typeWhileFull();
  signIn(person);
  const newValue = crypto.randomUUID();
  window.localStorage.setItem(phoneDraftLifetimeKey, newValue);
  window.dispatchEvent(
    new StorageEvent("storage", { key: phoneDraftLifetimeKey, newValue }),
  );

  expect(notice()).toBeUndefined();
  expect(leaveThePage()).toBe(true);
  expect(readLeavingDrafts().state).toBe("none");
  signIn(null);
  signIn(USER);
  expect(textOf("one")).toContain("before");
  expect(answerNow()).toBe("before");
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

it("does not bring back an answer that is older than its computer's", () => {
  const { saveDraft } = useInterviewDraftStore.getState();
  saveDraft(chat, "question", answer("first answer"));
  fillStorage();
  saveDraft(chat, "question", answer("a longer, second answer"));
  const held = readInterviewDraftSnapshot(chat, "question");
  if (held === null) throw new Error("the answer is gone");

  interviewDraftRememberSynced(held.draftId, 1, held.generation, undefined);
  expect(notice()).toBeUndefined();
  expect(answerNow()).toBe("a longer, second answer");

  signIn(null);
  signIn(USER);
  expect(answerNow()).toBeUndefined();
});

it("saves a refused answer with the next one", () => {
  const { saveDraft } = useInterviewDraftStore.getState();
  fillStorage();
  saveDraft(chat, "question", answer("does not fit"));
  window.localStorage.removeItem(FILLER);

  saveDraft(chat, "another", answer("fits"));

  expect(notice()).toBeUndefined();
  expect(JSON.stringify({ ...window.localStorage })).toContain("does not fit");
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

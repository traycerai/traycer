/**
 * The website with a full Local Storage: what a person typed on the start page
 * or as an answer stays, is said not to be saved, and still goes to the
 * connected computer.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { setWebApp } from "@/lib/mobile-app";
import { interviewDraftKeyPrefix } from "@/lib/persist/keys";
import {
  readInterviewDraftSnapshot,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  connect,
  drafts,
  FILLER,
  fillStorage,
  notice,
  pressRetry,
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

it("says that typed words are not saved, and saves them on Retry", () => {
  drafts().createDraftWithId("one", null);
  type("one", "before");
  fillStorage();

  type("one", "words that do not fit any more");

  expect(textOf("one")).toContain("do not fit any more");
  expect(notice()).toMatchObject({ title: "Your draft hasn't been saved." });
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);

  pressRetry();
  expect(notice()).toBeDefined();
  window.localStorage.removeItem(FILLER);
  pressRetry();

  expect(stored("one")).toContain("do not fit any more");
  expect(notice()).toBeUndefined();
});

it("goes on opening, closing and moving between drafts while one is not saved", () => {
  drafts().createDraftWithId("one", null);
  drafts().createDraftWithId("two", null);
  type("two", "saved words");
  type("one", "before");
  fillStorage();
  type("one", "words that do not fit any more");

  expect(() => {
    drafts().openDraft("two");
    drafts().closeDraft("two");
    drafts().createDraftWithId("three", null);
    drafts().openDraft("one");
  }).not.toThrow();

  expect(textOf("one")).toContain("do not fit any more");
  expect(textOf("two")).toContain("saved words");
});

it("sends the words to the connected computer, and then says nothing any more", async () => {
  drafts().createDraftWithId("one", null);
  type("one", "before");
  const { computer, session } = await connect(new Map());
  fillStorage();

  type("one", "words that do not fit any more");
  expect(notice()).toBeDefined();

  await session.flush(["one"]);

  expect(JSON.stringify(computer.rows.get("one"))).toContain(
    "do not fit any more",
  );
  expect(notice()).toBeUndefined();
  expect(stored("one")).not.toContain("do not fit any more");
});

it("saves the words as the page goes when room has come", () => {
  drafts().createDraftWithId("one", null);
  type("one", "before");
  fillStorage();
  type("one", "words that do not fit any more");
  window.localStorage.removeItem(FILLER);

  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);

  expect(leaving.defaultPrevented).toBe(false);
  expect(stored("one")).toContain("do not fit any more");
});

const HUGE = `${"a line of a log. ".repeat(353_000)} and my outro`;

it("keeps a draft that is larger than the whole storage on screen, and says so", () => {
  drafts().createDraftWithId("one", null);
  type("one", "first line");

  type("one", `first line ${HUGE}`);

  expect(textOf("one")).toContain("and my outro");
  expect(notice()).toMatchObject({
    title: "This draft is too large to save in this browser.",
    action: undefined,
  });
  expect(stored("one")).toContain("first line");

  // Retry can save the second one, so it is offered while that one waits.
  drafts().createDraftWithId("two", null);
  type("two", "before");
  fillStorage();
  type("two", "words that do not fit any more");
  expect(notice()).toMatchObject({ title: "Your draft hasn't been saved." });
  window.localStorage.removeItem(FILLER);
  pressRetry();
  expect(stored("two")).toContain("do not fit any more");
  expect(notice()).toMatchObject({
    title: "This draft is too large to save in this browser.",
    action: undefined,
  });

  type("one", "short again");
  expect(stored("one")).toContain("short again");
  expect(notice()).toBeUndefined();
});

it.each([
  ["had the first line", true],
  ["had nothing of it", false],
])(
  "brings such a draft back after a reload from a computer that %s",
  async (_name, hadFirstLine) => {
    drafts().createDraftWithId("one", null);
    type("one", "first line");
    const { computer, session, disconnect } = await connect(new Map());
    if (hadFirstLine) await session.flush(["one"]);
    type("one", `first line ${HUGE}`);
    await session.flush(["one"]);
    expect(JSON.stringify(computer.rows.get("one"))).toContain("and my outro");
    disconnect();

    signIn(null);
    signIn(USER);
    const again = await connect(computer.rows);
    await again.session.flush(drafts().drafts.map(({ id }) => id));

    expect(textOf("one")).toContain("and my outro");
    expect(JSON.stringify(again.computer.rows.get("one"))).toContain(
      "and my outro",
    );
    expect(drafts().drafts).toHaveLength(1);
  },
);

it("shows a computer's draft that does not fit, and says nothing about it", async () => {
  drafts().createDraftWithId("listed", null);
  type("listed", "words the computer has");
  const first = await connect(new Map());
  await first.session.flush(["listed"]);
  const { rows } = first.computer;
  expect(rows.size).toBe(1);
  reset();
  signIn(USER);
  fillStorage();

  await connect(rows);

  expect(textOf("listed")).toContain("words the computer has");
  expect(stored("listed")).toBe("");
  expect(notice()).toBeUndefined();
});

const answers = (otherText: string) => ({
  pageIndex: 0,
  answers: [{ selected: [], otherText, otherSelected: true }],
});

it("says that an answer is not saved, keeps it over another tab's save, and saves it on Retry", () => {
  const { saveDraft } = useInterviewDraftStore.getState();
  const chat = epic1Chat("chat-1");
  saveDraft(chat, "question", answers("before"));
  fillStorage();

  saveDraft(chat, "question", answers("an answer that does not fit any more"));
  expect(notice()).toMatchObject({ title: "Your draft hasn't been saved." });

  window.dispatchEvent(
    new StorageEvent("storage", { key: `${interviewDraftKeyPrefix()}other` }),
  );
  expect(
    readInterviewDraftSnapshot(chat, "question")?.answers[0]?.otherText,
  ).toBe("an answer that does not fit any more");

  window.localStorage.removeItem(FILLER);
  pressRetry();
  expect(JSON.stringify({ ...window.localStorage })).toContain(
    "an answer that does not fit any more",
  );
  expect(notice()).toBeUndefined();
});

it("keeps a setting in this tab when it cannot be saved", () => {
  fillStorage();
  const before = useSettingsStore.getState().showGreeting;

  expect(() => {
    useSettingsStore.setState({ showGreeting: !before });
    useLandingPanelStore.setState({ activeInstanceId: "x".repeat(100) });
  }).not.toThrow();

  expect(useSettingsStore.getState().showGreeting).toBe(!before);
  useSettingsStore.setState({ showGreeting: before });
});

it("saves a refused computer pick with the next one", () => {
  const { setSelection } = useSurfaceHostSelectionStore.getState();
  fillStorage();
  setSelection("composer:first", "refused-computer");
  window.localStorage.removeItem(FILLER);

  setSelection("composer:second", "next-computer");

  const saved = JSON.stringify({ ...window.localStorage });
  expect(saved).toContain("next-computer");
  expect(saved).toContain("refused-computer");
});

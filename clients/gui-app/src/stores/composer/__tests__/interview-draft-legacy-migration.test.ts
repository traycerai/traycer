import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { interviewDraftKey } from "@/lib/persist";
import {
  readInterviewDraftSnapshot,
  rehydrateInterviewDraftsFromStorage,
  useInterviewDraftStore,
} from "../interview-draft-store";

const RETIRED_KEY = "traycer-gui-app:interview-drafts:chat-1:block-1";
const TASK_A = "task-a";
const TASK_B = "task-b";
const CHAT = "chat-1";
const BLOCK = "block-1";

function row(overrides: Record<string, unknown>): string {
  return JSON.stringify({
    pageIndex: 1,
    answers: [{ selected: ["Alpha"], otherText: "", otherSelected: false }],
    draftId: "draft-1",
    ...overrides,
  });
}

function retiredKeys(): ReadonlyArray<string> {
  const keys: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key?.startsWith("traycer-gui-app:interview-drafts:")) keys.push(key);
  }
  return keys;
}

beforeEach(() => {
  window.localStorage.clear();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
});

afterEach(() => {
  window.localStorage.clear();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
});

describe("an interview draft saved by today's build, keyed by chat and block", () => {
  it("moves under its task with its value minus the task, and the same chat id in another task sees nothing", () => {
    window.localStorage.setItem(
      RETIRED_KEY,
      row({ targetEpicId: TASK_A, draftId: "draft-a" }),
    );

    rehydrateInterviewDraftsFromStorage();

    const moved = window.localStorage.getItem(
      interviewDraftKey(TASK_A, CHAT, BLOCK),
    );
    expect(JSON.parse(moved ?? "null")).toMatchObject({
      pageIndex: 1,
      draftId: "draft-a",
    });
    expect(moved).not.toContain("targetEpicId");
    expect(
      readInterviewDraftSnapshot({ epicId: TASK_A, chatId: CHAT }, BLOCK),
    ).toMatchObject({ draftId: "draft-a" });
    expect(
      readInterviewDraftSnapshot({ epicId: TASK_B, chatId: CHAT }, BLOCK),
    ).toBeNull();
    expect(retiredKeys()).toEqual([]);
  });

  it.each([
    ["names no task", { targetEpicId: null }],
    ["carries no task field", {}],
  ])("is deleted when it %s", (_name, fields) => {
    window.localStorage.setItem(RETIRED_KEY, row(fields));

    rehydrateInterviewDraftsFromStorage();

    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(window.localStorage.length).toBe(0);
  });

  it("is deleted when it does not parse, and nothing is written for the task it names", () => {
    window.localStorage.setItem(
      RETIRED_KEY,
      row({ targetEpicId: TASK_A }).slice(0, -1),
    );

    rehydrateInterviewDraftsFromStorage();

    expect(
      window.localStorage.getItem(interviewDraftKey(TASK_A, CHAT, BLOCK)),
    ).toBeNull();
    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(window.localStorage.length).toBe(0);
  });

  it("is dropped when its task already holds a row for the chat and block, which stays as it was", () => {
    const saved = row({ draftId: "draft-saved", pageIndex: 3 });
    window.localStorage.setItem(interviewDraftKey(TASK_A, CHAT, BLOCK), saved);
    window.localStorage.setItem(
      RETIRED_KEY,
      row({ targetEpicId: TASK_A, draftId: "draft-retired" }),
    );

    rehydrateInterviewDraftsFromStorage();

    expect(
      window.localStorage.getItem(interviewDraftKey(TASK_A, CHAT, BLOCK)),
    ).toBe(saved);
    expect(retiredKeys()).toEqual([]);
    expect(
      readInterviewDraftSnapshot({ epicId: TASK_A, chatId: CHAT }, BLOCK),
    ).toMatchObject({ draftId: "draft-saved" });
  });
});

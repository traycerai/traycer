import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { interviewDraftKey, interviewDraftKeyPrefix } from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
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
const USER_ID = "user-interview-migration";

function stampedInterviewKey(
  epicId: string,
  chatId: string,
  blockId: string,
): string {
  const prefix = interviewDraftKeyPrefix();
  const suffix = interviewDraftKey(epicId, chatId, blockId).slice(
    prefix.length,
  );
  return `${prefix}${stampDraftKey(USER_ID, suffix)}`;
}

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
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.getState().setSignedOut();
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
      stampedInterviewKey(TASK_A, CHAT, BLOCK),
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
      window.localStorage.getItem(stampedInterviewKey(TASK_A, CHAT, BLOCK)),
    ).toBe(saved);
    expect(retiredKeys()).toEqual([]);
    expect(
      readInterviewDraftSnapshot({ epicId: TASK_A, chatId: CHAT }, BLOCK),
    ).toMatchObject({ draftId: "draft-saved" });
  });
});

describe("retired interview drafts moved one at a time", () => {
  const RETIRED_X = "traycer-gui-app:interview-drafts:chat-x:b1";
  const RETIRED_Y = "traycer-gui-app:interview-drafts:chat-y:b2";

  it("keep a row whose write storage refuses and place every other row, and move the refused one on the next load", () => {
    const refusedKey = interviewDraftKey(TASK_A, "chat-x", "b1");
    const savedZ = row({ draftId: "draft-z" });
    window.localStorage.setItem(
      RETIRED_X,
      row({ targetEpicId: TASK_A, draftId: "draft-x" }),
    );
    window.localStorage.setItem(
      RETIRED_Y,
      row({ targetEpicId: TASK_A, draftId: "draft-y" }),
    );
    window.localStorage.setItem(
      interviewDraftKey(TASK_A, "chat-z", "b3"),
      savedZ,
    );
    const store = window.localStorage;
    const write = store.setItem.bind(store);
    const refusal = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key: string, value: string) => {
        if (key === refusedKey) throw new Error("quota");
        write(key, value);
      });

    rehydrateInterviewDraftsFromStorage();

    const held = (chatId: string, blockId: string): unknown =>
      readInterviewDraftSnapshot({ epicId: TASK_A, chatId }, blockId)?.draftId;
    expect(held("chat-z", "b3")).toBe("draft-z");
    expect(held("chat-y", "b2")).toBe("draft-y");
    expect(held("chat-x", "b1")).toBeUndefined();
    expect(window.localStorage.getItem(RETIRED_X)).not.toBeNull();
    expect(window.localStorage.getItem(RETIRED_Y)).toBeNull();
    refusal.mockRestore();

    rehydrateInterviewDraftsFromStorage();

    expect(held("chat-x", "b1")).toBe("draft-x");
    expect(window.localStorage.getItem(RETIRED_X)).toBeNull();
  });

  it("are read once, so the moved value is the one whose task was read", () => {
    window.localStorage.setItem(
      RETIRED_KEY,
      row({
        targetEpicId: TASK_A,
        answers: [{ selected: ["one"], otherText: "", otherSelected: false }],
      }),
    );
    const store = window.localStorage;
    const read = store.getItem.bind(store);
    let retiredReads = 0;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation((key: string) => {
      if (key !== RETIRED_KEY) return read(key);
      retiredReads += 1;
      return retiredReads === 1
        ? read(key)
        : row({
            targetEpicId: TASK_A,
            answers: [
              { selected: ["two"], otherText: "", otherSelected: false },
            ],
          });
    });

    rehydrateInterviewDraftsFromStorage();

    expect(
      JSON.parse(read(stampedInterviewKey(TASK_A, CHAT, BLOCK)) ?? "null"),
    ).toMatchObject({ answers: [{ selected: ["one"] }] });
  });
});

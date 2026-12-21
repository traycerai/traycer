import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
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

beforeEach(() => installFakeWebLocks().restore);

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
  it.each(["released", "task", "stamped"])(
    "keeps only the canonical answer across a second hydration from %s",
    async (origin) => {
      const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
      const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
      let from = stampedInterviewKey(TASK_A, old, BLOCK);
      if (origin === "released") from = RETIRED_KEY.replace(CHAT, old);
      if (origin === "task") from = interviewDraftKey(TASK_A, old, BLOCK);
      const answers = [
        { selected: ["Beta"], otherText: "", otherSelected: false },
      ];
      window.localStorage.setItem(
        from,
        row({ targetEpicId: TASK_A, draftId: "old-answer", answers }),
      );
      window.localStorage.setItem(
        stampedInterviewKey(TASK_A, chatId, BLOCK),
        row({ draftId: "current-answer" }),
      );
      for (let i = 0; i < 2; i++) {
        rehydrateInterviewDraftsFromStorage();
        await withAccountStorageLock(() => undefined);
        expect(
          readInterviewDraftSnapshot({ epicId: TASK_A, chatId }, BLOCK),
        ).toMatchObject({
          draftId: "current-answer",
          answers: [{ selected: ["Alpha"] }],
        });
        expect(
          readInterviewDraftSnapshot({ epicId: TASK_A, chatId: old }, BLOCK),
        ).toBeNull();
        expect(
          window.localStorage.getItem(stampedInterviewKey(TASK_A, old, BLOCK)),
        ).toBeNull();
        expect(
          window.localStorage.getItem(
            stampedInterviewKey(TASK_A, chatId, BLOCK),
          ),
        ).toContain("current-answer");
      }
    },
  );

  it("cannot publish a stamped answer while the phone storage grant is refused", () => {
    const locks = installFakeWebLocks();
    const allow = locks.refuseRequests();
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const from = stampedInterviewKey(TASK_A, old, BLOCK);
    const to = stampedInterviewKey(TASK_A, chatId, BLOCK);
    const raw = row({ draftId: "held" });
    window.localStorage.setItem(from, raw);
    try {
      rehydrateInterviewDraftsFromStorage();
      expect(
        readInterviewDraftSnapshot({ epicId: TASK_A, chatId }, BLOCK),
      ).toBeNull();
      expect(window.localStorage.getItem(to)).toBeNull();
      expect(window.localStorage.getItem(from)).toBe(raw);
    } finally {
      allow();
      locks.restore();
    }
  });

  it("withholds an answer collision until retirement, then clears the winner without reviving its predecessor", async () => {
    const locks = installFakeWebLocks();
    const allow = locks.refuseRequests();
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const address = {
      epicId: TASK_A,
      chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
    };
    const from = stampedInterviewKey(TASK_A, old, BLOCK),
      to = stampedInterviewKey(TASK_A, address.chatId, BLOCK);
    localStorage.setItem(from, row({ draftId: "old" }));
    localStorage.setItem(to, row({ draftId: "winner" }));
    try {
      rehydrateInterviewDraftsFromStorage();
      const store = useInterviewDraftStore.getState();
      expect(readInterviewDraftSnapshot(address, BLOCK)).toBeNull();
      store.clearDraft(address, BLOCK);
      store.saveDraft(address, BLOCK, { pageIndex: 2, answers: [] });
      expect(readInterviewDraftSnapshot(address, BLOCK)).toBeNull();
      expect(localStorage.getItem(to)).toBe(row({ draftId: "winner" }));
      expect(localStorage.getItem(from)).toBe(row({ draftId: "old" }));
      allow();
      await withAccountStorageLock(() => undefined);
      const load = async () => {
        rehydrateInterviewDraftsFromStorage();
        await withAccountStorageLock(() => undefined);
      };
      await load();
      expect(readInterviewDraftSnapshot(address, BLOCK)?.draftId).toBe(
        "winner",
      );
      expect(localStorage.getItem(from)).toBeNull();
      store.clearDraft(address, BLOCK);
      for (let i = 0; i < 2; i++) {
        await load();
        expect(readInterviewDraftSnapshot(address, BLOCK)).toBeNull();
        expect(localStorage.getItem(to)).toBeNull();
        expect(localStorage.getItem(from)).toBeNull();
      }
    } finally {
      allow();
      locks.restore();
    }
  });

  it("only shows an answer at a stored address and retries a refused copy", async () => {
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const from = stampedInterviewKey(TASK_A, old, BLOCK);
    const to = stampedInterviewKey(TASK_A, chatId, BLOCK);
    const raw = row({ draftId: "first" });
    const storage = window.localStorage;
    storage.setItem(from, raw);
    storage.setItem(
      stampedInterviewKey(TASK_B, CHAT, "other"),
      row({ draftId: "second" }),
    );
    const write = storage.setItem.bind(storage);
    const refusal = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === to) throw new Error("quota");
        write(key, value);
      });
    for (const attempt of [1, 2]) {
      rehydrateInterviewDraftsFromStorage();
      await withAccountStorageLock(() => undefined);
      const visible = readInterviewDraftSnapshot(
        { epicId: TASK_A, chatId },
        BLOCK,
      );
      expect(visible?.draftId).toBe(attempt === 1 ? undefined : "first");
      expect(visible !== null).toBe(storage.getItem(to) !== null);
      expect(
        readInterviewDraftSnapshot({ epicId: TASK_B, chatId: CHAT }, "other")
          ?.draftId,
      ).toBe("second");
      if (attempt === 1) {
        expect(storage.getItem(from)).toBe(raw);
        expect(storage.getItem(to)).toBeNull();
        refusal.mockRestore();
      }
    }
    expect(storage.getItem(from)).toBeNull();
    expect(storage.getItem(to)).toBe(raw);
  });

  it("moves the stamped task-keyed answer without leaving a stale copy", async () => {
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const from = stampedInterviewKey(TASK_A, old, BLOCK);
    const raw = row({ draftId: "answer" });
    window.localStorage.setItem(from, raw);
    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);
    expect(window.localStorage.getItem(from)).toBeNull();
    expect(
      window.localStorage.getItem(stampedInterviewKey(TASK_A, chatId, BLOCK)),
    ).toBe(raw);
  });

  it("keeps a phase answer with the same block and task after chat migration", async () => {
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const chatId = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    window.localStorage.setItem(
      RETIRED_KEY.replace(CHAT, old),
      row({ targetEpicId: TASK_A }),
    );
    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);
    expect(
      readInterviewDraftSnapshot({ epicId: TASK_A, chatId }, BLOCK),
    ).toMatchObject({ draftId: "draft-1", pageIndex: 1 });
    expect(
      readInterviewDraftSnapshot({ epicId: TASK_B, chatId }, BLOCK),
    ).toBeNull();
  });

  it("moves under its task with its value minus the task, and the same chat id in another task sees nothing", async () => {
    window.localStorage.setItem(
      RETIRED_KEY,
      row({ targetEpicId: TASK_A, draftId: "draft-a" }),
    );

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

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
  ])("is deleted when it %s", async (_name, fields) => {
    window.localStorage.setItem(RETIRED_KEY, row(fields));

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(window.localStorage.length).toBe(0);
  });

  it("is deleted when it does not parse, and nothing is written for the task it names", async () => {
    window.localStorage.setItem(
      RETIRED_KEY,
      row({ targetEpicId: TASK_A }).slice(0, -1),
    );

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

    expect(
      window.localStorage.getItem(interviewDraftKey(TASK_A, CHAT, BLOCK)),
    ).toBeNull();
    expect(useInterviewDraftStore.getState().draftsByAddress).toEqual({});
    expect(window.localStorage.length).toBe(0);
  });

  it("is dropped when its task already holds a row for the chat and block, which stays as it was", async () => {
    const saved = row({ draftId: "draft-saved", pageIndex: 3 });
    window.localStorage.setItem(interviewDraftKey(TASK_A, CHAT, BLOCK), saved);
    window.localStorage.setItem(
      RETIRED_KEY,
      row({ targetEpicId: TASK_A, draftId: "draft-retired" }),
    );

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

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

  it("keep a row whose write storage refuses and place every other row, and move the refused one on the next load", async () => {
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
    await withAccountStorageLock(() => undefined);

    const held = (chatId: string, blockId: string): unknown =>
      readInterviewDraftSnapshot({ epicId: TASK_A, chatId }, blockId)?.draftId;
    expect(held("chat-z", "b3")).toBe("draft-z");
    expect(held("chat-y", "b2")).toBe("draft-y");
    expect(held("chat-x", "b1")).toBeUndefined();
    expect(window.localStorage.getItem(RETIRED_X)).not.toBeNull();
    expect(window.localStorage.getItem(RETIRED_Y)).toBeNull();
    refusal.mockRestore();

    rehydrateInterviewDraftsFromStorage();
    await withAccountStorageLock(() => undefined);

    expect(held("chat-x", "b1")).toBe("draft-x");
    expect(window.localStorage.getItem(RETIRED_X)).toBeNull();
  });

  it("are read once, so the moved value is the one whose task was read", async () => {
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
    await withAccountStorageLock(() => undefined);

    expect(
      JSON.parse(read(stampedInterviewKey(TASK_A, CHAT, BLOCK)) ?? "null"),
    ).toMatchObject({ answers: [{ selected: ["one"] }] });
  });
});

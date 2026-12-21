import {
  COMPOSER_KEY,
  canvasAnnotation,
  ADDRESS,
  OTHER_ADDRESS,
  doc,
  temporaryDirectories,
  mains,
  launchMain,
  openDraftWindow,
  relaunchAfterChromiumLoss,
  draftKeysInLocalStorage,
  composerText,
} from "./durable-drafts.fixture";
import "fake-indexeddb/auto";
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { writeLegacyStage } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/desktop-state-test-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
  readLegacyMark,
} from "./desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "./desktop-draft-window";

describe("drafts an earlier build left in Local Storage", () => {
  const ANSWER = {
    questionIdentity: "q-1",
    selected: ["Yes"],
    selectedOptionIndices: [0],
    otherText: "typed answer",
    otherSelected: true,
  };
  const INTERVIEW_SOURCE = `traycer-gui-app:interview-drafts-by-task:${chatDraftKey(ADDRESS)}:block-1`;

  function writeInterviewSource(draftId: string): void {
    window.localStorage.setItem(
      INTERVIEW_SOURCE,
      JSON.stringify({ pageIndex: 0, answers: [], draftId }),
    );
  }

  /** A main whose writes to a file matching `pattern` wait for `release`. */
  async function launchHoldingWrites(pattern: RegExp): Promise<{
    main: DesktopStateTestMain;
    held: Promise<void>;
    release: () => void;
  }> {
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    const main = await DesktopStateTestMain.createIn(
      temporaryDirectories.preferences === ""
        ? await mkdtemp(join(tmpdir(), "drafts-"))
        : temporaryDirectories.preferences,
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: async (path, data) => {
          if (pattern.test(path)) {
            reached.resolve();
            await gate.promise;
          }
          await nodeDesktopStateFs.writeFile(path, data);
        },
      },
    );
    temporaryDirectories.preferences = main.directory;
    mains.push(main);
    return { main, held: reached.promise, release: () => gate.resolve() };
  }

  /** The ledger's mark of the drafts family, as the folder holds it. */
  function draftsMark(): Promise<{ generation: number } | undefined> {
    return readLegacyMark(temporaryDirectories.preferences, "drafts");
  }

  /** What a stop after the destination's write and before the stage's proven removal leaves. */
  async function putBackStage(batch: unknown): Promise<void> {
    const mark = await draftsMark();
    if (mark === undefined) throw new Error("the drafts are not marked");
    await writeLegacyStage(
      temporaryDirectories.preferences,
      "drafts",
      mark.generation,
      batch,
    );
  }

  it("never takes in drafts an older build wrote after the drafts were taken in, and deletes them unread", async () => {
    // Something to take in, so the first launch takes the drafts in and marks them.
    writeInterviewSource("iv-first");
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("kept"), null);
    await main.quit();
    // Downgraded: the older build writes its own keys again.
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(OTHER_ADDRESS)]: {
              content: doc("older new"),
              selection: null,
            },
          },
        },
        version: 1,
      }),
    );
    const read = vi.spyOn(Storage.prototype, "getItem");

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Owner ruling, "No, bring 1.5.x drafts once": nothing after the mark.
    expect(composerText(second, ADDRESS)).toEqual(doc("kept"));
    expect(composerText(second, OTHER_ADDRESS)).toBeUndefined();
    expect(draftKeysInLocalStorage()).toEqual([]);
    expect(
      read.mock.calls.filter(([key]) => /composer-drafts-by-task/u.test(key)),
    ).toEqual([]);
  });

  it("takes in none of them after main accepted the Clear and quit before Chromium's sweep, and removes them", async () => {
    writeInterviewSource("iv-before-clear");
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: doc("composer text before the clear"),
              selection: null,
              draftId: "draft-before-clear",
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    await main.service.clear({ requestId: "clear" });
    await main.quit();

    const next = await launchMain();
    const relaunched = await openDraftWindow(next, "w1");
    expect(composerText(relaunched, ADDRESS)).toBeUndefined();
    await next.flush();
    expect(
      (await readdir(next.directory)).includes("composer-drafts-by-task.json")
        ? await readFile(
            join(next.directory, "composer-drafts-by-task.json"),
            "utf8",
          )
        : "",
    ).not.toContain("composer text before the clear");
    expect(window.localStorage.getItem(COMPOSER_KEY)).toBeNull();
    expect(
      relaunched.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
    expect(window.localStorage.getItem(INTERVIEW_SOURCE)).toBeNull();
    await next.flush();

    const after = await relaunchAfterChromiumLoss(next, "w1");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
  });

  it("waits for the first launch's import when Clear is pressed during it, then empties everything", async () => {
    writeInterviewSource("iv-first-launch");
    const { main, held, release } = await launchHoldingWrites(
      /legacy-drafts\.staged/u,
    );
    const opening = launchDesktopDraftWindow(main, "w1", null);
    await held;
    let cleared = false;
    const clear = main.service.clear({ requestId: "clear" }).then(() => {
      cleared = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    // The Clear waits for the import's own commit, in the same lane.
    expect(cleared).toBe(false);
    release();
    await opening;
    await clear;
    await main.flush();

    const after = await relaunchAfterChromiumLoss(main, "w1");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
  });

  it("takes in every source whatever room Local Storage has", async () => {
    writeInterviewSource("iv-near-quota");
    const setItem = Storage.prototype.setItem.bind(window.localStorage);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (key === "traycer-gui-app:interview-drafts-by-task") {
          throw new DOMException("full", "QuotaExceededError");
        }
        setItem(key, value);
      });
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    full.mockRestore();
    expect(
      first.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-near-quota");
    await main.quit();

    // The next launch reads nothing of it again.
    const roomy = await launchMain();
    expect(
      (
        await openDraftWindow(roomy, "w1")
      ).interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-near-quota");

    const after = await relaunchAfterChromiumLoss(roomy, "w1");
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-near-quota");
  });

  it("keeps the sources until the drafts are on disk, and takes them in at the next launch", async () => {
    writeInterviewSource("iv-unsaved");
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: {
              content: doc("unsaved"),
              selection: null,
            },
          },
        },
        version: 1,
      }),
    );
    // Main cannot write the draft records; the app is killed before it can.
    const failing = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: async (path, data) => {
          if (/(interview|composer)-drafts-by-task/u.test(path)) {
            throw new Error("EIO");
          }
          await nodeDesktopStateFs.writeFile(path, data);
        },
      },
    );
    temporaryDirectories.preferences = failing.directory;
    mains.push(failing);
    await openDraftWindow(failing, "w1");
    expect(window.localStorage.getItem(INTERVIEW_SOURCE)).not.toBeNull();
    expect(window.localStorage.getItem(COMPOSER_KEY)).not.toBeNull();

    const next = await launchMain();
    const relaunched = await openDraftWindow(next, "w1");
    expect(
      relaunched.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-unsaved");
    expect(composerText(relaunched, ADDRESS)).toEqual(doc("unsaved"));
    expect(draftKeysInLocalStorage()).toEqual([]);
  });

  it("keeps a draft removed after the import gone when main stopped before the stage's removal was proven", async () => {
    writeInterviewSource("iv-removed");
    const sources: Record<string, string> = {};
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key !== null) sources[key] = window.localStorage.getItem(key) ?? "";
    }
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    // A named removal.
    first.interviews.useInterviewDraftStore
      .getState()
      .clearDraft(ADDRESS, "block-1");
    await main.flush();
    await main.quit();
    // The batch the import staged, still there after the crash.
    for (const [key, value] of Object.entries(sources))
      window.localStorage.setItem(key, value);
    const { importLegacyLocalStorage } =
      await import("@/lib/persist/desktop-draft-import");
    let staged: unknown = null;
    await importLegacyLocalStorage(
      {
        importLegacy: (request) => {
          if (request.family === "drafts" && request.scan.kind === "complete")
            staged = request.scan.batch;
          return Promise.resolve({ kind: "kept", revision: 0 });
        },
      },
      window.localStorage,
    );
    await putBackStage(staged);

    const next = await launchMain();
    const relaunched = await openDraftWindow(next, "w1");
    expect(
      relaunched.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
    expect(await readdir(temporaryDirectories.preferences)).not.toContain(
      "legacy-drafts.staged.json",
    );
  });

  it("brings a hidden 1.5.x draft across once, after a draft at its address was written and removed", async () => {
    // Chromium shows an empty view on the first upgraded launch.
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    first.interviews.useInterviewDraftStore
      .getState()
      .saveDraft(ADDRESS, "block-1", { pageIndex: 1, answers: [ANSWER] });
    await main.flush();
    first.interviews.useInterviewDraftStore
      .getState()
      .clearDraft(ADDRESS, "block-1");
    await main.quit();
    expect(await draftsMark()).toBeUndefined();
    // A later launch's view shows the 1.5.x copy at that address.
    writeInterviewSource("iv-hidden");

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Owner ruling on (A), "Yes, bring it across once".
    expect(
      second.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-hidden");
    second.interviews.useInterviewDraftStore
      .getState()
      .clearDraft(ADDRESS, "block-1");
    await next.flush();
    await next.quit();
    expect(await draftsMark()).toBeDefined();

    writeInterviewSource("iv-hidden");
    const reopened = await openDraftWindow(await launchMain(), "w1");
    expect(
      reopened.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1"),
    ).toBeNull();
  });

  it("marks nothing at a launch that could not read Local Storage, and brings its 1.5.x drafts across at the next", async () => {
    writeInterviewSource("iv-late");
    const unreadable = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("SecurityError");
      });
    const main = await launchMain();
    await openDraftWindow(main, "w1");
    await main.quit();
    unreadable.mockRestore();
    expect(await draftsMark()).toBeUndefined();

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Owner ruling, "Yes, bring it across once".
    expect(
      second.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-late");
    expect(await draftsMark()).toBeDefined();
  });

  it("serves main's draft at an address and takes the rest in when the mark failed the launch before", async () => {
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(ADDRESS)]: { content: doc("1.5.x"), selection: null },
            [chatDraftKey(OTHER_ADDRESS)]: {
              content: doc("1.5.x other"),
              selection: null,
            },
          },
        },
        version: 1,
      }),
    );
    let ledgerFails = true;
    const failing = await DesktopStateTestMain.createWithSessionAndFs(
      new DesktopStateTestAuthSession(),
      {
        ...nodeDesktopStateFs,
        writeFile: async (path, data) => {
          // The ledger's temp file: its rename never happens.
          if (ledgerFails && /[/\\]import\.\d+\.\d+\.tmp$/u.test(path))
            throw new Error("EIO");
          await nodeDesktopStateFs.writeFile(path, data);
        },
      },
    );
    temporaryDirectories.preferences = failing.directory;
    mains.push(failing);
    const first = await openDraftWindow(failing, "w1");
    expect(composerText(first, ADDRESS)).toBeUndefined();
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, doc("typed this launch"), null);
    ledgerFails = false;
    await failing.flush();
    expect(draftKeysInLocalStorage()).toContain(COMPOSER_KEY);
    await failing.quit();

    const next = await launchMain();
    const second = await openDraftWindow(next, "w1");
    // Main's row wins at its address; the rest is taken in, once.
    expect(composerText(second, ADDRESS)).toEqual(doc("typed this launch"));
    expect(composerText(second, OTHER_ADDRESS)).toEqual(doc("1.5.x other"));
    expect(draftKeysInLocalStorage()).toEqual([]);
  });

  it.each([false, true])(
    "keeps a phase answer and cards private until the desktop stage commits (collision %s)",
    async (collision) => {
      const old = {
        ...ADDRESS,
        chatId: "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation",
      };
      const current = {
        ...ADDRESS,
        chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
      };
      const answer = (a: typeof old) =>
        "traycer-gui-app:interview-drafts-by-task:" +
        chatDraftKey(a) +
        ":block-1";
      const saved = (draftId: string) =>
        JSON.stringify({ pageIndex: 0, answers: [ANSWER], draftId });
      const cardSlot = "traycer-gui-app:composer-canvas-annotations-by-task:w1";
      window.localStorage.setItem(answer(old), saved("old-answer"));
      if (collision)
        window.localStorage.setItem(answer(current), saved("winner"));
      window.localStorage.setItem(
        COMPOSER_KEY,
        JSON.stringify({
          version: 1,
          state: {
            drafts: {
              [chatDraftKey(old)]: {
                content: doc("phase"),
                draftId: "phase-draft",
                selection: null,
              },
            },
          },
        }),
      );
      window.localStorage.setItem(
        cardSlot,
        JSON.stringify({
          [chatDraftKey(old)]: [canvasAnnotation("phase-card", null)],
        }),
      );
      const { main, held, release } = await launchHoldingWrites(
        /legacy-drafts[.]staged/u,
      );
      const opening = openDraftWindow(main, "w1");
      try {
        await held;
        expect(window.localStorage.getItem(answer(old))).toContain(
          "old-answer",
        );
        expect(window.localStorage.getItem(cardSlot)).toContain(old.chatId);
        expect(await readdir(main.directory)).not.toContain(
          "interview-drafts-by-task.json",
        );
      } finally {
        release();
      }
      const first = await opening;
      const verify = (view: typeof first) => {
        expect(
          view.interviews.readInterviewDraftSnapshot(old, "block-1"),
        ).toBeNull();
        expect(
          view.interviews.readInterviewDraftSnapshot(current, "block-1")
            ?.draftId,
        ).toBe(collision ? "winner" : "old-answer");
        const drafts = view.composer.useComposerDraftStore.getState().drafts;
        expect(drafts[chatDraftKey(old)]).toBeUndefined();
        expect(
          drafts[chatDraftKey(current)]?.browserAnnotations.map(
            (v) => v.annotationId,
          ),
        ).toEqual(["phase-card"]);
      };
      verify(first);
      const next = await relaunchAfterChromiumLoss(main, "w1");
      verify(next.window);
      await next.main.flush();
      for (const family of ["interview", "composer"]) {
        const file = await readFile(
          join(next.main.directory, family + "-drafts-by-task.json"),
          "utf8",
        );
        expect(file).toContain(current.chatId);
        expect(file).not.toContain(old.chatId);
        if (collision) expect(file).not.toContain("old-answer");
      }
    },
  );

  it("keeps both phase draft sources until desktop IPC accepts the imported keys", async () => {
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const target = "c8f38387-e5f8-5019-8f4f-a609a3f4f27e";
    const chat = chatDraftKey({ ...ADDRESS, chatId: old });
    const source =
      "traycer-gui-app:interview-drafts-by-task:" + chat + ":block-1";
    window.localStorage.setItem(
      COMPOSER_KEY,
      JSON.stringify({
        state: {
          drafts: { [chat]: { content: doc("phase"), draftId: "draft" } },
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      source,
      JSON.stringify({ pageIndex: 0, answers: [], draftId: "answer" }),
    );
    const { importLegacyLocalStorage } =
      await import("@/lib/persist/desktop-draft-import");
    let saved = "";
    let refuse = true;
    vi.useFakeTimers();
    try {
      await importLegacyLocalStorage(
        {
          importLegacy: (request) => {
            if (
              request.family === "drafts" &&
              request.scan.kind === "complete"
            ) {
              if (refuse) return Promise.reject(new Error("IPC unavailable"));
              saved = JSON.stringify(request.scan.batch);
              return Promise.resolve({ kind: "done", revision: 1 });
            }
            return Promise.resolve({ kind: "kept", revision: 0 });
          },
        },
        window.localStorage,
      );
      expect(saved).toBe("");
      expect(window.localStorage.getItem(COMPOSER_KEY)).toContain(old);
      expect(window.localStorage.getItem(source)).toContain("answer");
      refuse = false;
      await vi.advanceTimersByTimeAsync(1000);
      expect(saved).toContain(target);
      expect(saved).toContain(target + ":block-1");
      expect(saved).not.toContain(old);
      expect(window.localStorage.getItem(COMPOSER_KEY)).toBeNull();
      expect(window.localStorage.getItem(source)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("imports a released phase draft once at the address the desktop edits", async () => {
    const old = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90-phase-conversation";
    const current = {
      ...ADDRESS,
      chatId: "c8f38387-e5f8-5019-8f4f-a609a3f4f27e",
    };
    window.localStorage.setItem(
      "traycer-gui-app:composer-drafts",
      JSON.stringify({
        state: {
          drafts: {
            [old]: {
              content: doc("before migration"),
              selection: null,
              draftId: "phase-draft",
              targetEpicId: current.epicId,
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    expect(composerText(first, current)).toEqual(doc("before migration"));
    first.composer.useComposerDraftStore
      .getState()
      .setSnapshot(current, doc("after migration"), null);
    const next = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(next.window, current)).toEqual(doc("after migration"));
    await next.main.flush();
    const saved = await readFile(
      join(next.main.directory, "composer-drafts-by-task.json"),
      "utf8",
    );
    expect(saved).toContain(current.chatId);
    expect(saved).not.toContain(old);
    expect(saved).not.toContain("before migration");
  });

  it("takes in a draft from before drafts were kept by task when Local Storage has no room to move it", async () => {
    window.localStorage.setItem(
      "traycer-gui-app:composer-drafts",
      JSON.stringify({
        state: {
          drafts: {
            [ADDRESS.chatId]: {
              content: doc("kept by chat"),
              selection: null,
              draftId: "draft-by-chat",
              targetEpicId: ADDRESS.epicId,
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    window.localStorage.setItem(
      `traycer-gui-app:interview-drafts:${ADDRESS.chatId}:block-1`,
      JSON.stringify({
        pageIndex: 0,
        answers: [],
        draftId: "iv-by-chat",
        targetEpicId: ADDRESS.epicId,
      }),
    );
    const setItem = Storage.prototype.setItem.bind(window.localStorage);
    const full = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key, value) => {
        if (
          key === COMPOSER_KEY ||
          key.startsWith("traycer-gui-app:interview-drafts-by-task")
        ) {
          throw new DOMException("full", "QuotaExceededError");
        }
        setItem(key, value);
      });
    const main = await launchMain();
    const first = await openDraftWindow(main, "w1");
    full.mockRestore();
    expect(composerText(first, ADDRESS)).toEqual(doc("kept by chat"));
    expect(
      first.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")?.draftId,
    ).toBe("iv-by-chat");
    // The retired keys go once their drafts are the main process's.
    expect(draftKeysInLocalStorage()).toEqual([]);
    await main.flush();

    const after = await relaunchAfterChromiumLoss(main, "w1");
    expect(composerText(after.window, ADDRESS)).toEqual(doc("kept by chat"));
    expect(
      after.window.interviews.readInterviewDraftSnapshot(ADDRESS, "block-1")
        ?.draftId,
    ).toBe("iv-by-chat");
  });
});

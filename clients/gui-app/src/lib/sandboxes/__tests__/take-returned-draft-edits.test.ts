import { afterEach, describe, expect, it, vi } from "vitest";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import { composerDoc } from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";
import {
  DRAFT,
  FIRST,
  MESSAGE,
  cleanUp,
  during,
  giveBack,
  holdSave,
  openWindow,
  paragraphs,
  returned,
  startMain,
  until,
  type Main,
  type Window,
} from "./take-returned-draft.fixture";

/** Fakes the timers the take waits and retries on, once its window is open. */
function fakeTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

describe("taking a returned message into its task's New bot draft (concurrent edits)", () => {
  afterEach(async () => {
    vi.useRealTimers();
    await cleanUp();
  });

  it.each([
    {
      save: "fails",
      edit: "replaced in this window",
      typist: "this window",
      newer: composerDoc("newer"),
      move: "occupied",
      startPage: [DRAFT],
    },
    {
      save: "fails",
      edit: "replaced in another window",
      typist: "another window",
      newer: composerDoc("newer"),
      move: "occupied",
      startPage: [DRAFT],
    },
    {
      save: "fails",
      edit: "added below the message",
      typist: "this window",
      newer: paragraphs(FIRST, "newer"),
      move: "both",
      startPage: [DRAFT],
    },
    {
      save: "succeeds",
      edit: "replaced in another window",
      typist: "another window",
      newer: composerDoc("newer"),
      move: "occupied",
      startPage: [DRAFT],
    },
    {
      save: "succeeds",
      edit: "added below the message",
      typist: "this window",
      newer: paragraphs(FIRST, "newer"),
      move: "moved",
      startPage: [],
    },
  ])(
    "answers $move and keeps text $edit while a save that $save is out",
    async ({ save, typist, newer, move, startPage }) => {
      const m = await startMain(nodeDesktopStateFs);
      const other = await openWindow(m, "w2");
      const w = await openWindow(m, "w1");
      await giveBack(m, w.windowId, composerDoc(FIRST));
      const held = holdSave(w);
      fakeTimers();
      const took = w.takeReturnedDraft(MESSAGE);
      await until(m, held.out);
      if (typist === "this window") {
        w.typeInNewBot(newer);
      } else {
        await until(m, () => other.newBot() !== undefined);
        other.typeInNewBot(newer);
      }
      await until(m, () =>
        JSON.stringify(w.newBot()?.content).includes("newer"),
      );

      held.answer(save === "succeeds");

      await expect(during(m, took)).resolves.toBe(move);
      expect(w.newBot()?.content).toEqual(newer);
      expect(w.startPageIds()).toEqual(startPage);
    },
  );

  it("keeps a Start-page draft edited while the save is out", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const save = holdSave(w);
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await until(m, save.out);

    w.typeInStartPage(composerDoc("edited"));
    save.answer(true);

    await expect(during(m, took)).resolves.toBe("moved");
    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expectStartPageEdit(w);
  });

  it("keeps a Start-page draft with work on its way into it when the move is saved", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    const save = holdSave(w);
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await until(m, save.out);

    w.beginWorkInStartPage();
    save.answer(true);

    await expect(during(m, took)).resolves.toBe("moved");
    expect(w.newBot()?.content).toEqual(composerDoc(FIRST));
    expect(w.startPageIds()).toEqual([DRAFT]);
  });

  it("keeps a Start-page draft edited before the deletion is tried again", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    m.ledger.fs.failNext = "write";
    fakeTimers();
    const took = w.takeReturnedDraft(MESSAGE);
    await untilDeletionFailed(m);

    w.typeInStartPage(composerDoc("edited"));

    await expect(during(m, took)).resolves.toBe("moved");
    expectStartPageEdit(w);
  });

  it("moves an edit the Start-page editor has not written yet", async () => {
    const { m, w } = await returned(nodeDesktopStateFs, composerDoc(FIRST));
    fakeTimers();
    w.typeInStartPage(composerDoc("edited"));

    await expect(during(m, w.takeReturnedDraft(MESSAGE))).resolves.toBe(
      "moved",
    );

    expect(w.newBot()?.content).toEqual(composerDoc("edited"));
    expect(w.startPageIds()).toEqual([]);
  });
});

/** Advances until main has refused the take's first deletion. */
function untilDeletionFailed(m: Main): Promise<void> {
  return until(m, () => m.ledger.fs.failNext === null);
}

function expectStartPageEdit(w: Window): void {
  expect(w.startPageDrafts()).toMatchObject([
    { id: DRAFT, content: composerDoc("edited") },
  ]);
}

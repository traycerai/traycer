import { expect, it } from "vitest";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";
import {
  address,
  holdComposerProjections,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

function expectSavedIn(
  windows: Renderer[],
  revision: number,
  text: string,
): void {
  for (const window of windows) {
    const draft = window.composer.readComposerDraftSnapshot(address);
    expect(draft.content).toEqual(lines(text));
    expect(draft.hostRevision).toBe(revision);
    expect(draft.syncedGeneration).toBe(draft.generation);
  }
}

it("continues the second window’s saved word after a late answer to the first save", async () => {
  const { one, two, saveOne, saveTwo, saveOneUnanswered, saved } =
    await openTwoWindows(null);
  typeInWindow(one, lines("hello"));
  const finish = await saveOneUnanswered();
  try {
    typeInWindow(two, lines("helloworld"));
    await saveTwo();
  } finally {
    await finish();
  }
  expectSavedIn([one, two], 2, "helloworld");
  typeInWindow(one, lines("helloworldagain"));
  await saveOne();

  expect(saved()).toEqual([lines("helloworldagain")]);
  expectSavedIn([one, two], 3, "helloworldagain");
});

it("keeps exactly three intentional repetitions when the third window saves the second", async () => {
  const {
    main,
    openThird,
    connect,
    one,
    two,
    saved,
    saveOne,
    saveOneUnanswered,
  } = await openTwoWindows(null);
  const three = await openThird();
  const third = await connect(three);
  typeInWindow(one, lines("hello"));
  const finish = await saveOneUnanswered();
  try {
    typeInWindow(two, lines("hellohello"));
    await main.flush();
    await third.session.refresh();
    await main.flush();
  } finally {
    await finish();
  }
  await third.session.flush(null);
  await main.flush();
  expectSavedIn([one, two, three], 2, "hellohello");
  typeInWindow(one, lines("hellohellohello"));
  await saveOne();

  expect(saved()).toEqual([lines("hellohellohello")]);
  expectSavedIn([one, two, three], 3, "hellohellohello");
});

it("removes the text sent elsewhere after a sibling saved it without an echo", async () => {
  const { main, one, two, saveTwo, computer, saved } =
    await openTwoWindows(null);
  typeInWindow(one, lines("hello world"));
  await saveTwo();
  expectSavedIn([one, two], 1, "hello world");
  typeInWindow(one, lines("hello world locally"));
  await main.flush();

  const draftId = one.composer.readComposerDraftSnapshot(address).draftId;
  if (!draftId) throw new Error("expected a shared draft");
  computer.rows.delete(draftId);
  one.composer.reconcileComposerDraft(address, draftId, null);
  await main.flush();
  expect(shownIn(one)).toEqual(lines(" locally"));
  expect(shownIn(two)).toEqual(lines(" locally"));
  await saveTwo();
  expect(saved()).toEqual([lines(" locally")]);
});

it("applies another device’s replacement to the sibling’s saved version and keeps the new suffix", async () => {
  const {
    main,
    openThird,
    connect,
    one,
    two,
    saveTwo,
    saveOneUnanswered,
    computer,
    saved,
  } = await openTwoWindows(null);
  const three = await openThird();
  const third = await connect(three);
  typeInWindow(one, lines("hello"));
  const finish = await saveOneUnanswered();
  try {
    typeInWindow(two, lines("alpha beta"));
    await saveTwo();
  } finally {
    await finish();
  }
  expectSavedIn([one, two, three], 2, "alpha beta");
  typeInWindow(three, lines("alpha beta local"));
  await main.flush();
  const row = computer.rows.values().next().value;
  if (row?.kind !== "chat-composer")
    throw new Error("expected a saved chat draft");
  computer.rows.set(row.draftId, {
    ...row,
    revision: 3,
    portable: { ...row.portable, content: lines("hello") },
  });
  await third.session.refresh();
  await third.session.flush(null);
  await main.flush();

  expect(saved()).toEqual([lines("hello local")]);
  expectSavedIn([one, two, three], 4, "hello local");
});

it("carries a save into typing that overtook the window’s acknowledgement notice", async () => {
  const { main, openThird, connect, one, saveTwo, computer } =
    await openTwoWindows(null);
  const notices = holdComposerProjections(main, "w3");
  const three = await openThird();
  await connect(three);
  typeInWindow(one, lines("hello world"));
  await main.flush();
  expect(shownIn(three)).toEqual(lines("hello world"));
  notices.hold();
  try {
    await saveTwo();
    expectSavedIn([one], 1, "hello world");
    expect(three.composer.readComposerDraftSnapshot(address).hostRevision).toBe(
      0,
    );
    typeInWindow(three, lines("hello world local"));
    typeInWindow(three, lines("hello world locally"));
    await main.flush();
  } finally {
    notices.release();
  }
  await main.flush();
  const id = one.composer.readComposerDraftSnapshot(address).draftId;
  if (!id) throw new Error("missing shared draft");
  computer.rows.delete(id);
  one.composer.reconcileComposerDraft(address, id, null);
  await main.flush();
  expect(shownIn(three)).toEqual(lines(" locally"));
  await saveTwo();
  expectSavedIn([one, three], 1, " locally");
});

it.each(["answered", "closed"])(
  "reconsiders a remote send when the outstanding save is %s",
  async (mode) => {
    const {
      main,
      one,
      two,
      first,
      second,
      computer,
      saveOneUnanswered,
      saveTwo,
      saved,
    } = await openTwoWindows(lines("base"));
    typeInWindow(one, lines("new base"));
    const answer = await saveOneUnanswered();
    try {
      typeInWindow(two, lines("new base local"));
      await main.flush();
      if (mode === "closed") first.release();
      const { draftId } = two.composer.readComposerDraftSnapshot(address);
      if (!draftId) throw new Error("missing shared draft");
      computer.rows.delete(draftId);
      second.emitFrame({
        kind: "delete",
        draftId,
        hasBinaryPayload: false,
        revision: 3,
        storeSeq: 4,
      });
      await main.flush();
    } finally {
      await answer();
    }
    await saveTwo();
    // If the writer died, only the earlier base is known to have been sent.
    expect(saved()).toEqual([
      lines(mode === "closed" ? "new  local" : " local"),
    ]);
  },
);

it("applies a remote replacement to the accepted save even if the answer follows the replacement", async () => {
  const { main, one, two, computer, saveOneUnanswered, saveTwo, saved } =
    await openTwoWindows(lines("base"));
  typeInWindow(one, lines("new base"));
  const answer = await saveOneUnanswered();
  try {
    typeInWindow(two, lines("new base local"));
    await main.flush();
    const [row] = computer.rows.values();
    if (row.kind !== "chat-composer") throw new Error("missing shared draft");
    computer.rows.set(row.draftId, {
      ...row,
      revision: 3,
      portable: { ...row.portable, content: lines("new remote") },
    });
    await saveTwo();
  } finally {
    await answer();
  }
  await saveTwo();
  expect(saved()).toEqual([lines("new remote local")]);
});

it.each(["delete", "upsert"] as const)(
  "installs a waiting %s after a late answer even without another keystroke",
  async (kind) => {
    const { main, one, two, second, computer, saveOneUnanswered } =
      await openTwoWindows(lines("base"));
    typeInWindow(one, lines("new base"));
    const answer = await saveOneUnanswered();
    try {
      const [row] = computer.rows.values();
      if (row.kind !== "chat-composer") throw new Error("missing shared draft");
      const frame = {
        draftId: row.draftId,
        revision: 3,
        storeSeq: 101,
        hasBinaryPayload: false,
      };
      if (kind === "delete") {
        computer.rows.delete(row.draftId);
        second.emitFrame({ ...frame, kind });
      } else {
        const draft = {
          ...row,
          revision: 3,
          portable: { ...row.portable, content: lines("remote base") },
        };
        computer.rows.set(row.draftId, draft);
        second.emitFrame({ ...frame, kind, draft });
      }
      await main.flush();
      expect(shownIn(two)).toEqual(lines("new base"));
    } finally {
      await answer();
    }
    await main.flush();
    if (kind === "upsert") expectSavedIn([one, two], 3, "remote base");
    else
      for (const window of [one, two])
        expect(
          window.composer.readComposerDraftSnapshot(address).draftId,
        ).toBeNull();
  },
);

it("retains a waiting second revision when an echo of the first arrives before its reply", async () => {
  const { one, two, main, computer, saveOneUnanswered } =
    await openTwoWindows(null);
  typeInWindow(one, lines("hello"));
  const finish = await saveOneUnanswered();
  try {
    const [row] = computer.rows.values();
    if (row.kind !== "chat-composer") throw new Error("missing shared draft");
    expect(row.revision).toBe(1);

    const remote = {
      ...row,
      revision: 2,
      portable: { ...row.portable, content: lines("remote hello") },
    };
    computer.rows.set(row.draftId, remote);
    for (const draft of [remote, row]) {
      two.composer.reconcileComposerDraft(address, draft.draftId, draft);
    }
  } finally {
    await finish();
  }
  await main.flush();
  expectSavedIn([one, two], 2, "remote hello");
});

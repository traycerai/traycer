import { EMPTY_DOCUMENT } from "@/lib/drafts/__tests__/listing-draft-host";
import { expect, it } from "vitest";
import { address } from "./mirrored-draft-delivery-test-support";
import { sendFromWindow } from "./chat-draft-send-recovery.fixture";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

function seededOrder<T>(values: readonly T[], seed: number): T[] {
  const shuffled = [...values];
  let state = seed;
  for (let index = shuffled.length - 1; index > 0; index--) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    const other = state % (index + 1);
    [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
  }
  return shuffled;
}

it("keeps each unsent word once across shuffled edits, replies, remote deletions and sends", async () => {
  const {
    main,
    one,
    two,
    first,
    second,
    connect,
    openThird,
    computer,
    saved,
    saveOneUnanswered,
  } = await openTwoWindows(null);
  const three = await openThird();
  const third = await connect(three);
  const windows = [one, two, three];
  const sessions = [first.session, second.session, third.session];
  let seed = 0x8365_5eed;
  const check = (text: string) => {
    for (const window of windows) expect(shownIn(window)).toEqual(lines(text));
    expect(saved()).toEqual([lines(text)]);
  };
  for (const word of ["one", "two", "three", "four", "five", "six"]) {
    const [writer, next, sender] = seededOrder(windows, seed++);
    typeInWindow(one, lines(word));
    const answer = await saveOneUnanswered();
    const start = word + " earth";
    try {
      typeInWindow(writer, lines(start));
      await main.flush();
      for (const hear of seededOrder(
        [answer, () => second.session.refresh(), () => third.session.refresh()],
        seed++,
      )) {
        await hear();
        await main.flush();
      }
    } finally {
      await answer();
    }
    const [saver, reader, last] = seededOrder(sessions, seed++);
    await saver.flush(null);
    await main.flush();
    check(start);

    // A second device prepends a word while our next writer appends one.
    const row = computer.rows.values().next().value;
    if (row?.kind !== "chat-composer") throw new Error("missing shared draft");
    typeInWindow(next, lines(start + " moon"));
    await main.flush();
    computer.rows.set(row.draftId, {
      ...row,
      revision: row.revision + 1,
      portable: { ...row.portable, content: lines("sun " + start) },
    });
    await reader.refresh();
    await main.flush();
    await last.flush(null);
    await main.flush();
    const sent = "sun " + start + " moon";
    check(sent);

    // A remote send removes that revision before our last word is saved.
    const remaining = "star" + word;
    typeInWindow(sender, lines(sent + " " + remaining));
    await main.flush();
    computer.rows.delete(row.draftId);
    for (const window of seededOrder(windows, seed++)) {
      window.composer.reconcileComposerDraft(address, row.draftId, null);
      await main.flush();
    }
    // Send the unsaved suffix before debounce. No later flush may revive it.
    for (const window of windows)
      expect(shownIn(window)).toEqual(lines(" " + remaining));
    sendFromWindow(sender);
    await main.flush();
    for (const session of seededOrder(sessions, seed++))
      await session.flush(null);
    await main.flush();
    for (const window of windows)
      expect(shownIn(window)).toEqual(EMPTY_DOCUMENT);
    expect(saved()).toEqual([]);
  }
});

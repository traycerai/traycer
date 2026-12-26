import { expect, it, vi } from "vitest";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

it.each(["same writer", "second writer"])(
  "recognizes a background save when the %s continues the word",
  async (who) => {
    const {
      main,
      one,
      two,
      first,
      second,
      openThird,
      connect,
      computer,
      saved,
    } = await openTwoWindows(null);
    const other = who === "same writer" ? two : await openThird();
    const background = other === two ? second : await connect(other);
    typeInWindow(one, lines("hello"));
    await main.flush();
    const answer = Promise.withResolvers<void>();
    computer.answers = answer.promise;
    const saving = background.session.flush(null);
    try {
      await vi.waitFor(() => expect(saved()).toEqual([lines("hello")]));
      computer.answers = Promise.resolve();
      if (other !== two) {
        typeInWindow(one, lines("hellow"));
        await main.flush();
      }
      typeInWindow(other === two ? one : other, lines("helloworld"));
      await main.flush();
      await first.session.refresh();
      await main.flush();
    } finally {
      answer.resolve();
      await saving;
      await main.flush();
    }
    await first.session.flush(null);
    await background.session.flush(null);
    await main.flush();
    expect(saved()).toEqual([lines("helloworld")]);
    for (const window of new Set([one, two, other])) {
      expect(shownIn(window)).toEqual(lines("helloworld"));
    }
  },
);

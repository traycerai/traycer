import { EMPTY_DOCUMENT } from "@/lib/drafts/__tests__/listing-draft-host";
import { expect, it } from "vitest";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";
import { sendFromWindow } from "./chat-draft-send-recovery.fixture";

const orders = [
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
] as const;

for (const [before, savedText, continued] of [
  [null, "hello", "helloworld"],
  [lines("hello world"), "hello world local", "hello world locally"],
] as const) {
  it.each(orders)(
    `keeps ${continued} when windows %i, %i, %i hear the save in turn and the last sends`,
    async (a, b, c) => {
      const {
        main,
        openThird,
        connect,
        one,
        two,
        second,
        saved,
        saveOneUnanswered,
      } = await openTwoWindows(before);
      const three = await openThird();
      const third = await connect(three);
      const windows = { 1: one, 2: two, 3: three };
      typeInWindow(one, lines(savedText));
      const acknowledge = await saveOneUnanswered();
      const typed = lines(continued);
      try {
        expect(shownIn(two)).toEqual(lines(savedText));
        typeInWindow(two, typed);
        await main.flush();
        expect(shownIn(three)).toEqual(typed);
        const hear = {
          1: acknowledge,
          2: () => second.session.refresh(),
          3: () => third.session.refresh(),
        };
        for (const id of [a, b, c]) {
          await hear[id]();
          await main.flush();
        }
        await third.session.flush(null);
        await main.flush();
        expect(saved()).toEqual([typed]);
        expect([one, two, three].map(shownIn)).toEqual([typed, typed, typed]);
        sendFromWindow(windows[c]);
        await main.flush();
        expect([one, two, three].map(shownIn)).toEqual([
          EMPTY_DOCUMENT,
          EMPTY_DOCUMENT,
          EMPTY_DOCUMENT,
        ]);
      } finally {
        await acknowledge();
      }
    },
  );
}

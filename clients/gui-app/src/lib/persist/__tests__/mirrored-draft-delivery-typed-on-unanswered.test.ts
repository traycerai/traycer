import { expect, it } from "vitest";
import {
  TYPED_ON,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

it.each(TYPED_ON)(
  "keeps it once where the first window has no answer to its save yet: $how",
  async ({ before, other, typed }) => {
    const { one, two, saveOneUnanswered, saveTwo, saved } =
      await openTwoWindows(before);
    typeInWindow(one, other);
    const answer = await saveOneUnanswered();
    expect(shownIn(two)).toEqual(other);

    typeInWindow(two, typed);
    await saveTwo();
    await answer();
    expect(saved()).toEqual([typed]);
    expect(shownIn(one)).toEqual(typed);
    expect(shownIn(two)).toEqual(typed);
  },
  20_000,
);

import { expect, it } from "vitest";
import {
  TYPED_ON,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

it.each(TYPED_ON)(
  "keeps it once in the first window too, which types on after the second saved: $how",
  async ({ before, other, typed }) => {
    const { one, two, saveOne, saveTwo, saved } = await openTwoWindows(before);
    typeInWindow(two, other);
    await saveTwo();
    expect(shownIn(one)).toEqual(other);

    typeInWindow(one, typed);
    await saveOne();
    await saveTwo();
    expect(saved()).toEqual([typed]);
    expect(shownIn(one)).toEqual(typed);
    expect(shownIn(two)).toEqual(typed);
  },
  20_000,
);

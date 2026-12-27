import { expect, it } from "vitest";
import {
  TYPED_ON,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

it.each(TYPED_ON)(
  "keeps another window's text once and all that is typed: $how",
  async ({ before, other, typed }) => {
    const { one, two, saveOne, saveTwo, saved } = await openTwoWindows(before);
    typeInWindow(one, other);
    await saveOne();
    expect(shownIn(two)).toEqual(other);

    typeInWindow(two, typed);
    await saveTwo();
    await saveOne();
    expect(saved()).toEqual([typed]);
    expect(shownIn(one)).toEqual(typed);
    expect(shownIn(two)).toEqual(typed);
  },
  20_000,
);

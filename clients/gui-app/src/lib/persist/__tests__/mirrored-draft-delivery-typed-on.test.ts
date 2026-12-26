/**
 * Two windows of the desktop app on one chat: a person types on in one of them
 * before it has heard that the other one's text was saved.
 */
import { expect, it } from "vitest";
import {
  lines,
  openTwoWindows,
  shownIn,
  typeInWindow,
} from "./mirrored-draft-typing.fixture";

const TYPED_ON = [
  {
    how: "on in a new draft's only word",
    before: null,
    other: lines("hello"),
    typed: lines("helloworld"),
  },
  {
    how: "on in the last word of an older draft",
    before: lines("hello world"),
    other: lines("hello world local"),
    typed: lines("hello world locally"),
  },
  {
    how: "a new line",
    before: lines("hello"),
    other: lines("hello world"),
    typed: lines("hello world", "and more"),
  },
  {
    how: "the same word again before it",
    before: null,
    other: lines("hello"),
    typed: lines("hellohello"),
  },
  {
    how: "the same line again above it",
    before: lines("before"),
    other: lines("hello"),
    typed: lines("hello", "hello"),
  },
];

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

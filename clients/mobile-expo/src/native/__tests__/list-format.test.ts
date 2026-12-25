import { describe, expect, test } from "vitest";

import { EnglishListFormat } from "../list-format";

const LISTS = [[], ["red"], ["red", "green"], ["red", "green", "blue"]];

describe("EnglishListFormat", () => {
  test.each([
    { locale: "en-US", type: "conjunction" },
    { locale: "en-US", type: "disjunction" },
    { locale: "en-GB", type: "conjunction" },
    { locale: "en-GB", type: "disjunction" },
  ] as const)("writes $locale $type lists as Intl does", ({ locale, type }) => {
    const actual = new EnglishListFormat(locale, { type });
    const real = new Intl.ListFormat(locale, { type });
    expect(LISTS.map((list) => actual.format(list))).toEqual(
      LISTS.map((list) => real.format(list)),
    );
  });

  test("defaults to an American 'and' list", () => {
    const list = ["red", "green", "blue"];
    expect(new EnglishListFormat(undefined, undefined).format(list)).toBe(
      new Intl.ListFormat("en-US").format(list),
    );
  });
});

import { describe, expect, it } from "vitest";
import { yesOrNo } from "../yes-or-no";

describe("yesOrNo", () => {
  it.each([
    "yes",
    "Yeah.",
    "go ahead",
    "send it",
    "sure, go ahead",
    "yes that's right",
    "That’s right",
    "it is",
    "sounds good",
    "um, yes please",
    "oh yes",
    "thank you, yes",
    "okay thank you",
    "yes, thanks",
  ])("reads %j as a yes", (said) => {
    expect(yesOrNo(said)).toBe("yes");
  });

  it.each([
    "no",
    "Nope.",
    "cancel",
    "don’t",
    "not yet",
    "never",
    "no, don't send it",
    "oh no thanks",
    "no that's not right",
  ])("reads %j as a no", (said) => {
    expect(yesOrNo(said)).toBe("no");
  });

  it.each([
    "do you send it",
    "yes?",
    "is that right",
    "yes but use the other branch",
    "no use the other branch",
    "not sure",
    "yes no",
    "yes well no",
    "yes, oh wait",
    "go",
    "please",
    "",
  ])("reads %j as neither", (said) => {
    expect(yesOrNo(said)).toBeNull();
  });
});

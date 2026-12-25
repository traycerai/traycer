import { describe, expect, it } from "vitest";
import { askedToHear, yesOrNo } from "../yes-or-no";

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

describe("askedToHear", () => {
  it.each([
    "say that again",
    "Say it again.",
    "repeat that",
    "Can you repeat that?",
    "um, say that again please",
  ])("reads %j as asking for the last thing again", (said) => {
    expect(askedToHear(said)).toBe("last");
  });

  it.each([
    "what are my choices",
    "What are my options?",
    "what are the choices",
    "what are the options",
    "what were my choices",
    "what were my options",
    "what were the choices",
    "what were the options",
    "um, what are my choices please",
  ])("reads %j as asking for the choices again", (said) => {
    expect(askedToHear(said)).toBe("choices");
  });

  it.each([
    "what are my choices for lunch",
    "repeat that three times",
    "say that again to the bot",
    "can you repeat that test",
    "what are your options",
    "again",
    "yes",
    "",
  ])("reads %j as asking for neither", (said) => {
    expect(askedToHear(said)).toBeNull();
  });
});

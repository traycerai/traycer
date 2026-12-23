import { fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { isPickerBackKey } from "@/lib/keybindings/picker-back-key";

interface Press {
  readonly key: string;
  readonly init: object;
  readonly typed: string;
}

/** Whether the rule takes `press`, made in a search field holding `typed`. */
function takes(press: Press): boolean {
  const field = document.createElement("input");
  field.value = press.typed;
  document.body.append(field);
  let taken = false;
  field.addEventListener("keydown", (event) => {
    taken = isPickerBackKey(event);
  });
  fireEvent.keyDown(field, { key: press.key, ...press.init });
  return taken;
}

describe("isPickerBackKey", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it.each(["Backspace", "ArrowLeft"])("takes %s in an empty field", (key) => {
    expect(takes({ key, init: {}, typed: "" })).toBe(true);
  });

  it.each<readonly [string, Press]>([
    ["with text typed", { key: "Backspace", init: {}, typed: "a" }],
    ["held down", { key: "Backspace", init: { repeat: true }, typed: "" }],
    ["composing", { key: "Backspace", init: { isComposing: true }, typed: "" }],
    [
      "ending a composition in Safari",
      { key: "Backspace", init: { keyCode: 229 }, typed: "" },
    ],
    [
      "with a modifier",
      { key: "ArrowLeft", init: { altKey: true }, typed: "" },
    ],
    ["for any other key", { key: "Escape", init: {}, typed: "" }],
  ])("leaves the key alone %s", (_case, press) => {
    expect(takes(press)).toBe(false);
  });

  it("leaves a key pressed on a button beside the field to the button", () => {
    const button = document.createElement("button");
    let taken = true;
    button.addEventListener("keydown", (event) => {
      taken = isPickerBackKey(event);
    });
    fireEvent.keyDown(button, { key: "Backspace" });
    expect(taken).toBe(false);
  });
});

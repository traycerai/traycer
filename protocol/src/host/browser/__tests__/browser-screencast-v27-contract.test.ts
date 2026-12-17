import { describe, expect, it } from "vitest";
import {
  BROWSER_SCREENCAST_FIELD_HINTS_MINOR,
  browserScreencastV26,
  browserScreencastV27,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const textFocus = {
  kind: "textFocus",
  hasBinaryPayload: false,
  armEpoch: 1,
  documentRevision: 4,
  settledTapId: 7,
  editable: true,
} as const;

const hints = {
  inputType: "text",
  inputMode: "email",
  enterKeyHint: "go",
  autocapitalize: "words",
  autocorrect: false,
  spellcheck: false,
} as const;

const textField = {
  kind: "textField",
  hasBinaryPayload: false,
  documentToken: "doc-1",
  sampleSeq: 0,
  targetToken: "field-1",
  mode: "mirrored",
  inputType: "text",
  inputMode: null,
  enterKeyHint: null,
  autocapitalize: "sentences",
  autocorrect: true,
  spellcheck: true,
  multiline: false,
  text: "Hello",
  windowStart: 0,
  selectionStart: 5,
  selectionEnd: 5,
  composingStart: null,
  composingEnd: null,
  appliedSeq: 0,
  refusedSeq: null,
  rect: { x: 10, y: 20, width: 200, height: 32 },
  caret: null,
} as const;

describe("browser.screencast@2.7 tap field hints contract", () => {
  it("registers 2.7 as the latest minor of the 2.x line", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.latestMinor).toBe(BROWSER_SCREENCAST_FIELD_HINTS_MINOR);
    expect(line.versions[7]?.contract).toBe(browserScreencastV27);
    expect(browserScreencastV27.schemaVersion).toEqual({ major: 2, minor: 7 });
  });

  it.each([
    { name: "no field", field: null },
    { name: "a field's six hints", field: hints },
  ])("accepts a textFocus answer carrying $name", ({ field }) => {
    const frame = { ...textFocus, field };

    expect(browserScreencastV27.serverFrameSchema.parse(frame)).toEqual(frame);
  });

  it.each([
    { name: "no field key", frame: textFocus },
    {
      name: "hints with an unknown key",
      frame: { ...textFocus, field: { ...hints, label: "Email" } },
    },
    {
      name: "hints missing spellcheck",
      frame: {
        ...textFocus,
        field: {
          inputType: hints.inputType,
          inputMode: hints.inputMode,
          enterKeyHint: hints.enterKeyHint,
          autocapitalize: hints.autocapitalize,
          autocorrect: hints.autocorrect,
        },
      },
    },
  ])("rejects a textFocus answer with $name", ({ frame }) => {
    expect(
      browserScreencastV27.serverFrameSchema.safeParse(frame).success,
    ).toBe(false);
  });

  it("parses a textField sample as 2.6 does", () => {
    expect(browserScreencastV27.serverFrameSchema.parse(textField)).toEqual(
      textField,
    );
    expect(browserScreencastV26.serverFrameSchema.parse(textField)).toEqual(
      textField,
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  browserScreencastV25,
  browserScreencastV26,
} from "@traycer/protocol/host/browser/contracts";
import { browserScreencastClientFrameSchemaV10 } from "@traycer/protocol/host/browser/contracts-v1";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const openRequest = {
  scope: { kind: "independent" },
  sessionId: "session-1",
  tabId: "tab-1",
  maxWidth: 1280,
  maxHeight: 720,
  quality: 80,
  format: "jpeg",
  role: "tile",
  handoffToken: null,
  viewerId: "viewer-1",
} as const;

const touch = {
  kind: "pointer",
  hasBinaryPayload: false,
  armEpoch: 1,
  seq: 2,
  type: "touchStart",
  touchId: 7,
  clientTimeMs: 1234,
  castSequence: 9,
  viewportEpoch: null,
  normalizedX: 0.25,
  normalizedY: 0.5,
  button: "left",
  buttons: 1,
  modifiers: 0,
  clickCount: 1,
  deltaX: 0,
  deltaY: 0,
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

describe("browser.screencast@2.6 native input contract", () => {
  it("registers 2.6 and adds viewer identity only to the new open request", () => {
    const line = hostStreamRpcRegistry["browser.screencast"][2];
    expect(line.versions[5]?.contract).toBe(browserScreencastV25);
    expect(line.versions[6]?.contract).toBe(browserScreencastV26);
    expect(browserScreencastV26.schemaVersion).toEqual({ major: 2, minor: 6 });
    expect(browserScreencastV26.openRequestSchema.parse(openRequest)).toEqual(
      openRequest,
    );
    expect(
      browserScreencastV25.openRequestSchema.safeParse(openRequest).success,
    ).toBe(false);
  });

  it("freezes the 2.6 textFocus frame without a field hints key", () => {
    const textFocus = {
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 1,
      documentRevision: 4,
      settledTapId: 7,
      editable: true,
    } as const;

    expect(browserScreencastV26.serverFrameSchema.parse(textFocus)).toEqual(
      textFocus,
    );
    expect(
      browserScreencastV26.serverFrameSchema.safeParse({
        ...textFocus,
        field: null,
      }).success,
    ).toBe(false);
  });

  it("accepts resumeField only on a valid 2.6 arm", () => {
    const resumeField = {
      documentToken: "doc-1",
      targetToken: "field-1",
    };
    const arm = {
      kind: "arm",
      hasBinaryPayload: false,
      armEpoch: 1,
    } as const;
    const markedArm = { ...arm, resumeField };

    expect(browserScreencastV26.clientFrameSchema.parse(markedArm)).toEqual(
      markedArm,
    );
    expect(
      browserScreencastV25.clientFrameSchema.safeParse(markedArm).success,
    ).toBe(false);
    expect(
      browserScreencastClientFrameSchemaV10.safeParse(markedArm).success,
    ).toBe(false);
    expect(browserScreencastV26.clientFrameSchema.parse(arm)).toEqual(arm);
    expect(browserScreencastV25.clientFrameSchema.parse(arm)).toEqual(arm);
    expect(browserScreencastClientFrameSchemaV10.parse(arm)).toEqual(arm);

    for (const invalid of [
      {
        ...markedArm,
        resumeField: { documentToken: "", targetToken: "field-1" },
      },
      {
        ...markedArm,
        resumeField: { documentToken: "doc-1", targetToken: "" },
      },
      {
        ...markedArm,
        resumeField: {
          documentToken: "d".repeat(257),
          targetToken: "field-1",
        },
      },
      {
        ...markedArm,
        resumeField: {
          documentToken: "doc-1",
          targetToken: "f".repeat(257),
        },
      },
      { ...markedArm, resumeField: { ...resumeField, extra: true } },
      { ...markedArm, unexpected: true },
    ]) {
      expect(
        browserScreencastV26.clientFrameSchema.safeParse(invalid).success,
      ).toBe(false);
    }

    const maximumLength = {
      ...arm,
      resumeField: {
        documentToken: "d".repeat(256),
        targetToken: "f".repeat(256),
      },
    };
    expect(browserScreencastV26.clientFrameSchema.parse(maximumLength)).toEqual(
      maximumLength,
    );

    const preArm = { ...arm, kind: "preArm" };
    expect(browserScreencastV26.clientFrameSchema.parse(preArm)).toEqual(
      preArm,
    );
    expect(
      browserScreencastV26.clientFrameSchema.safeParse({
        ...preArm,
        resumeField,
      }).success,
    ).toBe(false);
  });

  it("accepts timestamped touch pointer frames only on 2.6", () => {
    expect(
      browserScreencastV25.clientFrameSchema.safeParse(touch).success,
    ).toBe(false);
    expect(browserScreencastV26.clientFrameSchema.parse(touch)).toEqual(touch);
    for (const invalid of [
      { ...touch, touchId: undefined },
      { ...touch, clientTimeMs: undefined },
      { ...touch, clientTimeMs: Number.NaN },
    ]) {
      expect(
        browserScreencastV26.clientFrameSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });

  it("delivers field snapshots and exactly-once edit identities only on 2.6", () => {
    const ready = {
      kind: "textFieldReady",
      hasBinaryPayload: false,
      supported: true,
    } as const;
    const edit = {
      kind: "textEdit",
      hasBinaryPayload: false,
      armEpoch: 1,
      seq: 3,
      editSeq: 1,
      documentToken: "doc-1",
      targetToken: "field-1",
      deleteBefore: 0,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
      text: "!",
      composing: false,
    } as const;
    expect(
      browserScreencastV25.serverFrameSchema.safeParse(ready).success,
    ).toBe(false);
    expect(browserScreencastV26.serverFrameSchema.parse(ready)).toEqual(ready);
    expect(
      browserScreencastV25.serverFrameSchema.safeParse(textField).success,
    ).toBe(false);
    expect(browserScreencastV26.serverFrameSchema.parse(textField)).toEqual(
      textField,
    );
    expect(browserScreencastV25.clientFrameSchema.safeParse(edit).success).toBe(
      false,
    );
    expect(browserScreencastV26.clientFrameSchema.parse(edit)).toEqual(edit);
    expect(
      browserScreencastV26.clientFrameSchema.safeParse({ ...edit, editSeq: 0 })
        .success,
    ).toBe(false);

    const selection = {
      kind: "textSelect",
      hasBinaryPayload: false,
      armEpoch: 1,
      seq: 4,
      editSeq: 2,
      documentToken: "doc-1",
      targetToken: "field-1",
      selectionStart: 1,
      selectionEnd: 3,
    } as const;
    expect(
      browserScreencastV25.clientFrameSchema.safeParse(selection).success,
    ).toBe(false);
    expect(browserScreencastV26.clientFrameSchema.parse(selection)).toEqual(
      selection,
    );

    const read = {
      kind: "textRead",
      hasBinaryPayload: false,
      armEpoch: 1,
      seq: 5,
      editSeq: 3,
      documentToken: "doc-1",
      targetToken: "field-1",
    } as const;
    expect(browserScreencastV25.clientFrameSchema.safeParse(read).success).toBe(
      false,
    );
    expect(browserScreencastV26.clientFrameSchema.parse(read)).toEqual(read);
    for (const invalid of [
      { ...read, kind: undefined },
      { ...read, hasBinaryPayload: undefined },
      { ...read, hasBinaryPayload: true },
      { ...read, armEpoch: undefined },
      { ...read, armEpoch: -1 },
      { ...read, seq: undefined },
      { ...read, seq: 1.5 },
      { ...read, editSeq: undefined },
      { ...read, editSeq: 0 },
      { ...read, editSeq: -1 },
      { ...read, documentToken: undefined },
      { ...read, documentToken: 1 },
      { ...read, targetToken: undefined },
      { ...read, targetToken: null },
      { ...read, selectionStart: 0 },
      { ...read, selectionEnd: 0 },
      { ...read, text: "mutation" },
    ]) {
      expect(
        browserScreencastV26.clientFrameSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });
});

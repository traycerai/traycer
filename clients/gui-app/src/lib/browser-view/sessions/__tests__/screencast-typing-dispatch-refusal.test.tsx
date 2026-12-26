import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  presentedAt,
  textFocusFrame,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  PRESS_KINDS,
  refocusViaTap,
  field,
  hardLetter,
  lastRead,
  nextSample,
  reopenStream,
  timesTold,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function lastCharacter(
  mounted: MountedController,
): Extract<BrowserScreencastClientFrame, { kind: "keyboard" }> {
  const frame = mounted.sent.findLast(
    (candidate) => candidate.kind === "keyboard" && candidate.type === "char",
  );
  if (frame?.kind !== "keyboard" || frame.type !== "char")
    throw new Error("no character frame was sent");
  return frame;
}

function retireFieldAndCloseKeyboard(mounted: MountedController): void {
  mounted.controller.noteNavState("https://typing.test/start", false);
  mounted.controller.noteNavState("https://typing.test/next", true);
  mounted.controller.noteTextFocus(
    textFocusFrame({
      armEpoch: null,
      documentRevision: 2,
      settledTapId: null,
      editable: false,
    }),
  );
  expect(document.activeElement).not.toBe(mounted.imeInput);
}

describe("a late character dispatch refusal", () => {
  it("shows one notice after navigation retired the mirror, without replaying the character", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "k", "KeyK");
    const character = lastCharacter(mounted);
    const sentCharacters = mounted.sent.filter(
      (frame) => frame.kind === "keyboard" && frame.type === "char",
    ).length;

    retireFieldAndCloseKeyboard(mounted);
    mounted.controller.noteTypingRefused(character.armEpoch, character.seq);

    expect(timesTold(mounted.fieldConflicts)).toBe(1);
    expect(
      mounted.sent.filter(
        (frame) => frame.kind === "keyboard" && frame.type === "char",
      ),
    ).toHaveLength(sentCharacters);
  });

  it("ignores a delayed positive acknowledgement after navigation retirement", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "k", "KeyK");
    const character = lastCharacter(mounted);

    retireFieldAndCloseKeyboard(mounted);
    mounted.controller.noteInputAck(character.armEpoch, character.seq);

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("does not treat a refused text read as a character dispatch refusal", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "k", "KeyK");

    mounted.controller.noteTextField(
      field({ refusedSeq: lastRead(mounted), sampleSeq: nextSample() }),
    );

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("does not warn when an acknowledged character is followed by a refused read", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "k", "KeyK");
    const character = lastCharacter(mounted);
    mounted.controller.noteInputAck(character.armEpoch, character.seq);

    mounted.controller.noteTextField(
      field({ refusedSeq: lastRead(mounted), sampleSeq: nextSample() }),
    );

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("keeps a new field run active when the retired run's refusal arrives late", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "k", "KeyK");
    const retiredCharacter = lastCharacter(mounted);
    retireFieldAndCloseKeyboard(mounted);

    mounted.controller.noteTextFieldReady(true);
    mounted.controller.notePresentedFrame(presentedAt(2));
    refocusViaTap(mounted, 2);
    mounted.controller.noteTextField(
      field({
        documentToken: "document-2",
        targetToken: "field-2",
        sampleSeq: nextSample(),
      }),
    );
    const applyLatestRead = (): void => {
      const fieldText = mounted.imeInput.value;
      mounted.controller.noteTextField(
        field({
          documentToken: "document-2",
          targetToken: "field-2",
          text: fieldText,
          selectionStart: fieldText.length,
          selectionEnd: fieldText.length,
          appliedSeq: lastRead(mounted),
          sampleSeq: nextSample(),
        }),
      );
    };
    hardLetter(mounted, "m", "KeyM");
    const newCharacter = lastCharacter(mounted);
    expect(newCharacter.code).toBe("KeyM");
    mounted.controller.noteInputAck(newCharacter.armEpoch, newCharacter.seq);
    applyLatestRead();

    const characterCount = (): number =>
      mounted.sent.filter(
        (frame) => frame.kind === "keyboard" && frame.type === "char",
      ).length;
    const sentBeforeLaterLetters = characterCount();
    for (let index = 0; index < 24; index++) {
      const letter = String.fromCharCode(97 + index);
      hardLetter(mounted, letter, `Key${letter.toUpperCase()}`);
      const character = lastCharacter(mounted);
      expect(character.code).toBe(`Key${letter.toUpperCase()}`);
      mounted.controller.noteInputAck(character.armEpoch, character.seq);
      applyLatestRead();
    }
    expect(characterCount()).toBe(sentBeforeLaterLetters + 24);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);

    mounted.controller.noteTypingRefused(
      retiredCharacter.armEpoch,
      retiredCharacter.seq,
    );
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
    mounted.controller.noteTypingRefused(
      retiredCharacter.armEpoch,
      retiredCharacter.seq,
    );
    expect(timesTold(mounted.fieldConflicts)).toBe(1);

    hardLetter(mounted, "z", "KeyZ");
    const nextCharacter = lastCharacter(mounted);
    expect(nextCharacter.armEpoch).toBe(newCharacter.armEpoch);
    expect(nextCharacter.code).toBe("KeyZ");
    expect(characterCount()).toBe(sentBeforeLaterLetters + 25);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("ignores a refusal from a stream that has since reopened", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "m", "KeyM");
    const previousStreamCharacter = lastCharacter(mounted);

    mounted.controller.noteStreamLost(true);
    mounted.controller.retirePresentedFrame();
    reopenStream(mounted);
    mounted.controller.noteTypingRefused(
      previousStreamCharacter.armEpoch,
      previousStreamCharacter.seq,
    );

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });
  it("does not warn when a read refusal arrives after navigation retired the mirror", () => {
    const mounted = PRESS_KINDS[2].phone();
    hardLetter(mounted, "k", "KeyK");
    retireFieldAndCloseKeyboard(mounted);

    mounted.controller.noteTextField(
      field({ refusedSeq: lastRead(mounted), sampleSeq: nextSample() }),
    );

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });
});

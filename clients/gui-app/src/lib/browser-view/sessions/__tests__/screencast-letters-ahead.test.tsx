import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  FRAME_METADATA,
  fireTap,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  field,
  insert,
  readyMirroredField,
  timesTold,
  type TextField,
} from "@/lib/browser-view/sessions/__tests__/screencast-text-field-mirror-support";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

function mirrored(numbered: boolean): MountedController {
  return readyMirroredField({
    readHostIsMac: () => null,
    readNumberedKeys: () => numbered,
  });
}

/** A field whose host queues long typing for every tab. */
function longMirrored(): MountedController {
  return readyMirroredField({
    readHostIsMac: () => null,
    readNumberedKeys: () => true,
    readLongTyping: () => true,
  });
}

/** A finger's tap on the picture the person sees. */
function tapPicture(mounted: MountedController): void {
  const { controller, overlay } = mounted;
  controller.notePresentedFrame({
    sequence: 2,
    run: controller.noteFrameArrived(2, FRAME_METADATA),
  });
  fireTap(overlay, { clientX: 200, clientY: 300 });
}

/** A phone keyboard's key: the press, then the text it types at the caret. */
function typeLetter(mounted: MountedController, key: string): void {
  pressLetter(mounted, key, false);
}

function pressLetter(
  mounted: MountedController,
  key: string,
  repeat: boolean,
): void {
  const { controller, imeInput } = mounted;
  fireEvent.keyDown(imeInput, { key, code: codeOf(key), repeat });
  const beforeInput = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    inputType: "insertText",
    data: key,
  });
  fireEvent(imeInput, beforeInput);
  controller.handleBeforeInput(beforeInput);
  const { value, selectionStart, selectionEnd } = imeInput;
  imeInput.value =
    value.slice(0, selectionStart) + key + value.slice(selectionEnd);
  imeInput.setSelectionRange(selectionStart + 1, selectionStart + 1);
  fireEvent(imeInput, insert(key, "insertText"));
}

function codeOf(key: string): string {
  return `Key${key.toUpperCase()}`;
}

function releaseLetter(mounted: MountedController, key: string): void {
  fireEvent.keyUp(mounted.imeInput, { key, code: codeOf(key) });
}

/** Each letter pressed and let go, in order. */
function typeWord(mounted: MountedController, word: string): void {
  for (const key of word) {
    typeLetter(mounted, key);
    releaseLetter(mounted, key);
  }
}

/** What the page is given, in order; a key's number follows `#`. */
function operations(sent: readonly BrowserScreencastClientFrame[]): string[] {
  return sent.flatMap((frame) => {
    if (frame.kind === "keyboard") {
      const number =
        frame.editSeq === undefined ? "" : ` #${String(frame.editSeq)}`;
      return [`${frame.type} ${frame.key}${number}`];
    }
    if (frame.kind === "textRead") return [`read ${String(frame.editSeq)}`];
    if (frame.kind === "textEdit")
      return [`edit ${String(frame.editSeq)} ${frame.text}`];
    if (frame.kind === "pointer") return [`pointer ${frame.type}`];
    if (frame.kind === "navigate") return ["navigate"];
    return [];
  });
}

/** An unnumbered letter, as an older host takes every one. */
function plainLetter(key: string, seq: number): string[] {
  return [
    `rawKeyDown ${key}`,
    `char ${key}`,
    `read ${String(seq)}`,
    `keyUp ${key}`,
  ];
}

/** A mirrored head press: only the character names its field read. */
function headLetter(key: string, seq: number): string[] {
  return [
    `rawKeyDown ${key}`,
    `char ${key} #${String(seq)}`,
    `read ${String(seq)}`,
    `keyUp ${key}`,
  ];
}

function numberedLetter(key: string, seq: number): string[] {
  return [
    `rawKeyDown ${key} #${String(seq)}`,
    `char ${key} #${String(seq)}`,
    `read ${String(seq)}`,
    `keyUp ${key}`,
  ];
}

/** The page's sample of the field, its caret behind `text`. */
function sample(
  mounted: MountedController,
  text: string,
  answered: Pick<TextField, "appliedSeq" | "refusedSeq" | "targetToken">,
): void {
  mounted.controller.noteTextField(
    field({
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      sampleSeq: answered.appliedSeq + 1,
      ...answered,
    }),
  );
}

function applied(
  mounted: MountedController,
  text: string,
  appliedSeq: number,
): void {
  sample(mounted, text, {
    appliedSeq,
    refusedSeq: null,
    targetToken: "field-1",
  });
}

function refused(
  mounted: MountedController,
  text: string,
  appliedSeq: number,
  refusedSeq: number,
): void {
  sample(mounted, text, { appliedSeq, refusedSeq, targetToken: "field-1" });
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz";

/** The letters whose presses left, in order. */
function pressed(sent: readonly BrowserScreencastClientFrame[]): string {
  return sent
    .flatMap((frame) =>
      frame.kind === "keyboard" && frame.type === "char" ? [frame.key] : [],
    )
    .join("");
}

/** The most frames within one second, by the `times` of all of them. */
function mostInOneSecond(times: readonly number[]): number {
  return Math.max(
    ...times.map(
      (from) => times.filter((at) => at >= from && at < from + 1_000).length,
    ),
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("letters that leave ahead of their answers", () => {
  it("numbers the accepted head character while its down and release stay unnumbered", () => {
    const mounted = mirrored(true);

    typeWord(mounted, "abc");

    expect(operations(mounted.sent)).toEqual([
      ...headLetter("a", 1),
      ...numberedLetter("b", 2),
      ...numberedLetter("c", 3),
    ]);
    expect(mounted.imeInput.value).toBe("abc");

    applied(mounted, "a", 1);

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("holds the seventh unanswered letter, then sends the whole held run ahead as answers come in", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "abcdefghi");
    const first = [
      ...headLetter("a", 1),
      ...numberedLetter("b", 2),
      ...numberedLetter("c", 3),
      ...numberedLetter("d", 4),
      ...numberedLetter("e", 5),
      ...numberedLetter("f", 6),
    ];
    expect(operations(mounted.sent)).toEqual(first);

    applied(mounted, "abc", 3);

    expect(operations(mounted.sent)).toEqual([
      ...first,
      ...numberedLetter("g", 7),
      ...numberedLetter("h", 8),
      ...numberedLetter("i", 9),
    ]);
    expect(mounted.imeInput.value).toBe("abcdefghi");
  });

  it.each(["soft keyboard", "physical key"] as const)(
    "keeps a %s Backspace, and the letter after it, until every letter is answered",
    (keyboard) => {
      const mounted = mirrored(true);
      const { imeInput, sent } = mounted;
      typeWord(mounted, "ab");
      if (keyboard === "soft keyboard") {
        imeInput.value = "a";
        imeInput.setSelectionRange(1, 1);
        fireEvent(imeInput, insert("", "deleteContentBackward"));
      } else {
        fireEvent.keyDown(imeInput, { key: "Backspace", code: "Backspace" });
        fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });
      }
      typeWord(mounted, "c");
      const ahead = [...headLetter("a", 1), ...numberedLetter("b", 2)];
      expect(operations(sent)).toEqual(ahead);

      applied(mounted, "a", 1);
      expect(operations(sent)).toEqual(ahead);

      applied(mounted, "ab", 2);

      expect(operations(sent)).toEqual(
        keyboard === "soft keyboard"
          ? [...ahead, "edit 3 ", ...headLetter("c", 4)]
          : [
              ...ahead,
              "rawKeyDown Backspace",
              "keyUp Backspace",
              ...headLetter("c", 3),
            ],
      );
    },
  );

  it("sends a tap behind the letters already out, in an older host's order, and a letter after it with no number", () => {
    const script = (numbered: boolean): string[] => {
      const mounted = mirrored(numbered);
      typeWord(mounted, "ab");
      tapPicture(mounted);
      applied(mounted, "a", 1);
      applied(mounted, "ab", 2);
      typeWord(mounted, "c");
      const order = operations(mounted.sent).map((line) =>
        line.replace(/ #\d+$/, ""),
      );
      cleanup();
      vi.restoreAllMocks();
      return order;
    };
    const older = script(false);
    const newer = script(true);

    expect(older).toContain("pointer up");
    expect(newer).toEqual(older);

    const mounted = mirrored(true);
    typeWord(mounted, "ab");
    tapPicture(mounted);
    // The tap leaves behind both letters at once, and its probe behind it.
    expect(operations(mounted.sent)).toEqual([
      ...headLetter("a", 1),
      ...numberedLetter("b", 2),
      "pointer down",
      "pointer up",
      "read 3",
    ]);
    const tapped = mounted.sent.length;

    typeWord(mounted, "c");
    applied(mounted, "a", 1);
    applied(mounted, "ab", 2);
    applied(mounted, "ab", 3);

    // The tap may have moved focus, so the key names no read of this field.
    expect(operations(mounted.sent.slice(tapped))).toEqual([
      "rawKeyDown c",
      "char c",
      "keyUp c",
    ]);
  });

  it("sends a navigation behind the letters already out, without dropping one", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "ab");

    mounted.controller.requestNav({
      kind: "navigate",
      url: "https://example.test/next",
    });

    expect(operations(mounted.sent)).toEqual([
      ...headLetter("a", 1),
      ...numberedLetter("b", 2),
      "navigate",
      "read 3",
    ]);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("follows the page's rewrite of each letter as it is answered", () => {
    const mounted = mirrored(true);
    const { imeInput } = mounted;
    typeWord(mounted, "abc");
    expect(operations(mounted.sent)).toHaveLength(12);

    applied(mounted, "A", 1);
    expect(imeInput.value).toBe("Abc");
    applied(mounted, "AB", 2);
    expect(imeInput.value).toBe("ABc");
    applied(mounted, "ABC", 3);

    expect(imeInput.value).toBe("ABC");
    expect(imeInput.selectionStart).toBe(3);
    expect(operations(mounted.sent)).toHaveLength(12);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("sends the letters behind a refused one again, numbered on from the applied prefix and before held input", () => {
    const mounted = mirrored(true);
    const { imeInput, sent } = mounted;
    typeWord(mounted, "abc");
    typeLetter(mounted, "d");
    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    const before = sent.length;

    refused(mounted, "ab", 1, 2);

    const again = [
      ...numberedLetter("c", 2),
      "rawKeyDown d #3",
      "char d #3",
      "read 3",
    ];
    expect(operations(sent.slice(before))).toEqual(again);
    expect(imeInput.value).toBe("abcd");
    expect(timesTold(mounted.fieldConflicts)).toBe(0);

    releaseLetter(mounted, "d");
    applied(mounted, "abcd", 3);

    expect(operations(sent.slice(before))).toEqual([
      ...again,
      "keyUp d",
      "rawKeyDown ArrowLeft",
      "keyUp ArrowLeft",
    ]);
  });

  it("reports a refused head character once and keeps later typing without replaying it", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "a");
    const beforeRefusal = mounted.sent.length;

    refused(mounted, "", 0, 1);

    expect(operations(mounted.sent.slice(beforeRefusal))).toEqual([]);
    expect(pressed(mounted.sent)).toBe("a");
    expect(timesTold(mounted.fieldConflicts)).toBe(1);

    typeWord(mounted, "c");

    expect(pressed(mounted.sent)).toBe("ac");
  });

  it("sends nothing again, telling once, when the sample is one letter short of the refused one", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "abc");
    const before = mounted.sent.length;

    refused(mounted, "a", 1, 2);

    expect(operations(mounted.sent.slice(before))).toEqual([]);
    expect(mounted.imeInput.value).toBe("a");
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it.each(["the refusal", "the new field's sample"] as const)(
    "sends nothing again, telling once, when the refusal names another field and %s comes first",
    (order) => {
      const mounted = mirrored(true);
      typeWord(mounted, "abc");
      const before = mounted.sent.length;
      const other = (refusedSeq: number | null): void => {
        sample(mounted, "ab", {
          appliedSeq: 1,
          refusedSeq,
          targetToken: "field-2",
        });
      };

      if (order === "the new field's sample") other(null);
      other(2);

      expect(operations(mounted.sent.slice(before))).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    },
  );

  it("does not send a Backspace held behind a letter that was lost", () => {
    const mounted = mirrored(true);
    const { imeInput, sent } = mounted;
    typeWord(mounted, "abc");
    fireEvent.keyDown(imeInput, { key: "Backspace", code: "Backspace" });
    fireEvent.keyUp(imeInput, { key: "Backspace", code: "Backspace" });
    const before = sent.length;

    refused(mounted, "a", 1, 2);

    expect(operations(sent.slice(before))).toEqual([]);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("sends nothing again when a tap has left since, which may have moved focus", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "abc");
    tapPicture(mounted);
    const before = mounted.sent.length;

    refused(mounted, "ab", 1, 2);

    expect(
      operations(mounted.sent.slice(before)).filter((line) =>
        /^(rawKeyDown|char) /.test(line),
      ),
    ).toEqual([]);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("does not show a letter twice when the page reports it before answering its read", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "ab");
    expect(operations(mounted.sent)).toEqual([
      ...headLetter("a", 1),
      ...numberedLetter("b", 2),
    ]);

    applied(mounted, "ab", 1);
    expect(mounted.imeInput.value).toBe("ab");
    applied(mounted, "ab", 2);

    expect(mounted.imeInput.value).toBe("ab");
    expect(mounted.imeInput.selectionStart).toBe(2);
  });

  it("sends a held key's repeats ahead and releases it with one keyUp", () => {
    const mounted = mirrored(true);
    typeLetter(mounted, "a");
    pressLetter(mounted, "a", true);
    pressLetter(mounted, "a", true);
    releaseLetter(mounted, "a");

    expect(operations(mounted.sent)).toEqual([
      "rawKeyDown a",
      "char a #1",
      "read 1",
      "rawKeyDown a #2",
      "char a #2",
      "read 2",
      "rawKeyDown a #3",
      "char a #3",
      "read 3",
      "keyUp a",
    ]);
    expect(
      mounted.sent.flatMap((frame) =>
        frame.kind === "keyboard" && frame.type === "rawKeyDown"
          ? [frame.autoRepeat]
          : [],
      ),
    ).toEqual([false, true, true]);
  });

  it("sends one letter per answer, unnumbered, to a host that does not read numbers", () => {
    const mounted = mirrored(false);
    typeWord(mounted, "abc");
    expect(operations(mounted.sent)).toEqual(plainLetter("a", 1));

    applied(mounted, "a", 1);
    expect(operations(mounted.sent)).toEqual([
      ...plainLetter("a", 1),
      ...plainLetter("b", 2),
    ]);
    applied(mounted, "ab", 2);

    expect(operations(mounted.sent)).toEqual([
      ...plainLetter("a", 1),
      ...plainLetter("b", 2),
      ...plainLetter("c", 3),
    ]);
  });

  it("forgets the letters of a lost stream, sending none of them again", () => {
    const mounted = mirrored(true);
    const { controller, sent } = mounted;
    typeWord(mounted, "abc");
    controller.noteStreamLost(true);
    controller.retirePresentedFrame();
    controller.noteStreamOpened(true);
    controller.noteArmed(2);
    controller.noteTextFieldReady(true);
    const reconnected = sent.length;
    applied(mounted, "abc", 0);
    controller.setInputAccess("all");
    controller.notePresentedFrame({
      sequence: 2,
      run: controller.noteFrameArrived(2, FRAME_METADATA),
    });
    expect(operations(sent.slice(reconnected))).toEqual([]);

    // The new stream numbers from 1: only its own letters answer a refusal.
    typeWord(mounted, "de");
    const typed = sent.length;
    refused(mounted, "abcd", 0, 1);

    expect(operations(sent.slice(typed))).toEqual(numberedLetter("e", 1));
  });

  it.each([
    { where: "another document", documentToken: "document-2", told: 1 },
    { where: "the same field", documentToken: "document-1", told: 0 },
  ])(
    "for a refused letter sent ahead with the refusal on $where, tells $told time(s)",
    ({ documentToken, told }) => {
      const mounted = mirrored(true);
      typeWord(mounted, "ab");

      mounted.controller.noteTextField(
        field({
          documentToken,
          text: "ab",
          selectionStart: 2,
          selectionEnd: 2,
          appliedSeq: 1,
          refusedSeq: 2,
          sampleSeq: 2,
        }),
      );

      expect(timesTold(mounted.fieldConflicts)).toBe(told);
    },
  );

  it("tells nothing of a key's read still out when another document's field is shown", () => {
    const mounted = mirrored(true);
    typeWord(mounted, "a");

    mounted.controller.noteTextField(field({ documentToken: "document-2" }));

    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it.each([
    { host: "before 2.14", long: false, sentLetters: "abcdef", told: 1 },
    { host: "from 2.14 on", long: true, sentLetters: "abcdefghij", told: 0 },
  ])(
    "has sent '$sentLetters' of ten unanswered letters to a host $host when the page loads another document, telling $told time(s)",
    ({ long, sentLetters, told }) => {
      const mounted = long ? longMirrored() : mirrored(true);
      typeWord(mounted, "abcdefghij");

      mounted.controller.noteTextField(field({ documentToken: "document-2" }));

      expect(pressed(mounted.sent)).toBe(sentLetters);
      expect(timesTold(mounted.fieldConflicts)).toBe(told);
    },
  );

  it("holds the twenty-fifth unanswered letter for a host that queues long typing", () => {
    const mounted = longMirrored();

    typeWord(mounted, ALPHABET);

    expect(pressed(mounted.sent)).toBe(ALPHABET.slice(0, 24));
    expect(mounted.imeInput.value).toBe(ALPHABET);
  });

  it.each([
    { host: "before 2.14", long: false },
    { host: "from 2.14 on", long: true },
  ])(
    "sends forty held letters to a host $host in order, never over 90 frames in a second",
    async ({ long }) => {
      vi.useFakeTimers();
      const mounted = long ? longMirrored() : mirrored(true);
      const { sent } = mounted;
      const typed = ALPHABET + ALPHABET.slice(0, 14);
      typeWord(mounted, typed);
      await vi.advanceTimersByTimeAsync(1_000);
      const typedAtOnce = sent.length;
      const times: number[] = sent.map(() => -1_000);
      let answered = 0;
      // A quick page: every read is answered 10 ms after it left.
      for (let at = 0; at < 4_000; at += 10) {
        const done = pressed(sent).length;
        if (done > answered) {
          answered = done;
          applied(mounted, typed.slice(0, done), done);
        }
        while (times.length < sent.length) times.push(at);
        await vi.advanceTimersByTimeAsync(10);
        while (times.length < sent.length) times.push(at + 10);
      }

      expect(pressed(sent)).toBe(typed);
      expect(mounted.imeInput.value).toBe(typed);
      expect(mostInOneSecond(times.slice(typedAtOnce))).toBeLessThanOrEqual(90);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    },
  );

  it("flushes a pending wheel before the fortieth press and holds that press through its release", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    await vi.advanceTimersByTimeAsync(1_250);
    const typed = (ALPHABET + ALPHABET).slice(0, 40);

    for (const [index, key] of Array.from(typed).slice(0, 39).entries()) {
      typeLetter(mounted, key);
      releaseLetter(mounted, key);
      applied(mounted, typed.slice(0, index + 1), index + 1);
    }
    expect(
      mounted.sent.filter((frame) => frame.kind === "keyboard"),
    ).toHaveLength(117);

    const beforeWheel = mounted.sent.length;
    mounted.controller.handleWheel(
      new WheelEvent("wheel", {
        clientX: 200,
        clientY: 300,
        deltaY: 40,
      }),
      mounted.overlay,
    );
    const fortieth = typed[39];
    typeLetter(mounted, fortieth);
    releaseLetter(mounted, fortieth);
    expect(operations(mounted.sent.slice(beforeWheel))).toEqual([
      "pointer wheel",
    ]);
    expect(pressed(mounted.sent)).toBe(typed.slice(0, 39));

    await vi.advanceTimersByTimeAsync(16);
    expect(operations(mounted.sent.slice(beforeWheel))).toEqual([
      "pointer wheel",
    ]);
    expect(pressed(mounted.sent)).toBe(typed.slice(0, 39));

    await vi.advanceTimersByTimeAsync(1_000);
    const flushed = operations(mounted.sent.slice(beforeWheel));
    expect(flushed).toEqual([
      "pointer wheel",
      `rawKeyDown ${fortieth}`,
      `char ${fortieth} #40`,
      "read 40",
      `keyUp ${fortieth}`,
    ]);
    expect(
      mounted.sent
        .slice(beforeWheel)
        .filter((frame) => frame.kind === "keyboard" && frame.type === "keyUp"),
    ).toHaveLength(1);
    expect(pressed(mounted.sent)).toBe(typed);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("keeps sixty held letters within what the host takes in a second when the first of them arrive late", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    const { sent } = mounted;
    const typed = ALPHABET.repeat(3).slice(0, 60);
    typeWord(mounted, typed);
    const arrivals: number[] = sent.map(() => 100);
    let answered = 0;
    for (let at = 0; at < 4_000; at += 10) {
      while (arrivals.length < sent.length) arrivals.push(at);
      const done = pressed(
        sent.filter((_, index) => arrivals[index] <= at),
      ).length;
      if (done > answered) {
        answered = done;
        applied(mounted, typed.slice(0, done), done);
      }
      await vi.advanceTimersByTimeAsync(10);
    }

    expect(pressed(sent)).toBe(typed);
    // The host leaves a read out of its count.
    const counted = arrivals.filter(
      (_, index) => sent[index]?.kind !== "textRead",
    );
    expect(mostInOneSecond(counted)).toBeLessThanOrEqual(120);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("holds the forty-first physical press before down at the frame limit, then flushes it in order as soon as room opens", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    await vi.advanceTimersByTimeAsync(1_250);
    const typed = (ALPHABET + ALPHABET).slice(0, 41);
    const keys = Array.from(typed);

    for (const [index, key] of keys.slice(0, 40).entries()) {
      typeLetter(mounted, key);
      releaseLetter(mounted, key);
      applied(mounted, typed.slice(0, index + 1), index + 1);
    }

    const firstFortyKeys = mounted.sent.filter(
      (frame) => frame.kind === "keyboard",
    );
    expect(firstFortyKeys).toHaveLength(120);
    expect(pressed(mounted.sent)).toBe(typed.slice(0, 40));

    const beforeFortyFirst = mounted.sent.length;
    const fortyFirst = keys[40];
    typeLetter(mounted, fortyFirst);
    releaseLetter(mounted, fortyFirst);

    expect(mounted.sent.slice(beforeFortyFirst)).toEqual([]);
    expect(pressed(mounted.sent)).toBe(typed.slice(0, 40));

    await vi.advanceTimersByTimeAsync(1_000);

    expect(pressed(mounted.sent)).toBe(typed);
    expect(operations(mounted.sent.slice(beforeFortyFirst))).toEqual([
      `rawKeyDown ${fortyFirst}`,
      `char ${fortyFirst} #41`,
      "read 41",
      `keyUp ${fortyFirst}`,
    ]);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("sends twenty-three letters behind a refused one again, in order, once the frames before leave room", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    const { sent } = mounted;
    const typed = ALPHABET.slice(0, 24);
    typeWord(mounted, typed);
    const before = sent.length;

    refused(mounted, "a", 0, 1);
    expect(mounted.imeInput.value).toBe(typed);
    expect(pressed(sent.slice(before))).toBe("");
    await vi.advanceTimersByTimeAsync(1_250);
    expect(sent.length - before).toBeLessThanOrEqual(90);
    await vi.advanceTimersByTimeAsync(1_250);

    expect(pressed(sent.slice(before))).toBe(typed.slice(1));
    expect(
      sent
        .slice(before)
        .flatMap((frame) => (frame.kind === "textRead" ? [frame.editSeq] : [])),
    ).toEqual(Array.from({ length: 23 }, (_, index) => index + 1));
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  function sendThroughFortieth(
    mounted: MountedController,
    typed: string,
    acknowledgeFortieth: boolean,
  ): void {
    const keys = Array.from(typed);
    for (const [index, key] of keys.slice(0, 39).entries()) {
      typeLetter(mounted, key);
      releaseLetter(mounted, key);
      applied(mounted, typed.slice(0, index + 1), index + 1);
    }
    const fortieth = keys[39];
    typeLetter(mounted, fortieth);
    releaseLetter(mounted, fortieth);
    if (acknowledgeFortieth) applied(mounted, typed.slice(0, 40), 40);
  }

  it("recovers a paced suffix after refusing its head when the held window is full", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    await vi.advanceTimersByTimeAsync(1_250);
    const typed = (ALPHABET + ALPHABET).slice(0, 42);
    sendThroughFortieth(mounted, typed, false);
    const beforePacedSuffix = mounted.sent.length;
    typeWord(mounted, typed.slice(40, 42));
    expect(pressed(mounted.sent.slice(beforePacedSuffix))).toBe("");

    await vi.advanceTimersByTimeAsync(1_000);

    expect(pressed(mounted.sent.slice(beforePacedSuffix))).toBe(
      typed.slice(40, 42),
    );
    const beforeRecovery = mounted.sent.length;
    refused(mounted, typed.slice(0, 40), 39, 40);
    expect(pressed(mounted.sent.slice(beforeRecovery))).toBe("");
    expect(
      mounted.sent
        .slice(beforeRecovery)
        .some((frame) => frame.kind === "textRead"),
    ).toBe(false);

    await vi.advanceTimersByTimeAsync(249);
    expect(pressed(mounted.sent.slice(beforeRecovery))).toBe("");
    expect(
      mounted.sent
        .slice(beforeRecovery)
        .some((frame) => frame.kind === "textRead"),
    ).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const recovered = mounted.sent.slice(beforeRecovery);
    expect(pressed(recovered)).toBe(typed.slice(40, 42));
    expect(
      recovered.flatMap((frame) =>
        frame.kind === "textRead" ? [frame.editSeq] : [],
      ),
    ).toEqual([40, 41]);
    expect(
      recovered.filter(
        (frame) => frame.kind === "keyboard" && frame.type === "keyUp",
      ),
    ).toHaveLength(2);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("drops a paced suffix with one notice when the focused target changes", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    await vi.advanceTimersByTimeAsync(1_250);
    const typed = (ALPHABET + ALPHABET).slice(0, 42);
    sendThroughFortieth(mounted, typed, false);
    const beforePacedSuffix = mounted.sent.length;
    typeWord(mounted, typed.slice(40, 42));
    expect(pressed(mounted.sent.slice(beforePacedSuffix))).toBe("");

    sample(mounted, typed.slice(0, 40), {
      appliedSeq: 39,
      refusedSeq: null,
      targetToken: "field-2",
    });
    await vi.advanceTimersByTimeAsync(1_250);

    expect(pressed(mounted.sent.slice(beforePacedSuffix))).toBe("");
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("reports one notice when a paced head character is refused", async () => {
    vi.useFakeTimers();
    const mounted = longMirrored();
    await vi.advanceTimersByTimeAsync(1_250);
    const typed = (ALPHABET + ALPHABET).slice(0, 41);
    sendThroughFortieth(mounted, typed, true);
    const beforePacedHead = mounted.sent.length;
    typeWord(mounted, typed.slice(40));
    expect(pressed(mounted.sent.slice(beforePacedHead))).toBe("");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(pressed(mounted.sent.slice(beforePacedHead))).toBe(typed.slice(40));
    refused(mounted, typed.slice(0, 40), 40, 41);

    expect(pressed(mounted.sent.slice(beforePacedHead))).toBe(typed.slice(40));
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });
});

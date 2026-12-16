import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import type { MountedController } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  PRESS_KINDS,
  SECOND_TAP,
  TAP,
  carriesCharacter,
  expectFreshPressRestoresTyping,
  field,
  newWorld,
  isPress,
  expectOneOrder,
  focusProbesOf,
  orderRows,
  parseWire,
  pointersOf,
  runSchedule,
  subsetsOf,
  validOrders,
  type NamedEvent,
  settle,
  wireOf,
  type ScheduleWorld,
  insert,
  pageFrames,
  physical,
  tap,
  timesTold,
  typeIme,
  type PressKind,
  type TextField,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Samples the host sends here are numbered above everything a setup sent. */
let sampleSeq = 100;
function nextSample(): number {
  sampleSeq += 1;
  return sampleSeq;
}

/** Field B, which a tap or a Tab can move the page's focus to. */
function fieldB(overrides: Partial<TextField>): TextField {
  return field({
    targetToken: "field-2",
    text: "z",
    selectionStart: 1,
    selectionEnd: 1,
    sampleSeq: nextSample(),
    ...overrides,
  });
}

/** The reads of a field on the wire after `from`. */
function readsOf(
  mounted: MountedController,
  from: number,
  token: string,
): Extract<BrowserScreencastClientFrame, { kind: "textRead" }>[] {
  return mounted.sent
    .slice(from)
    .flatMap((frame) =>
      frame.kind === "textRead" && frame.targetToken === token ? [frame] : [],
    );
}

/** The last read on the wire: the probe of a press or a Tab not yet answered. */
function lastRead(mounted: MountedController): number {
  const read = mounted.sent.findLast((frame) => frame.kind === "textRead");
  if (read?.kind !== "textRead") throw new Error("no read was sent");
  return read.editSeq;
}

/** The page applies the probe: its focus stayed in A. */
function pageKeepsFocus(mounted: MountedController, text: string): void {
  mounted.controller.noteTextField(
    field({
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq: lastRead(mounted),
      sampleSeq: nextSample(),
    }),
  );
}

/** The page refuses the probe: its focus is in B. */
function pageMovesFocus(mounted: MountedController): void {
  mounted.controller.noteTextField(fieldB({ refusedSeq: lastRead(mounted) }));
}

/** What the page receives for a press, without its probe. */
function pressOnly(kind: PressKind): string[] {
  return kind.native
    ? ["pointer touchStart", "pointer touchEnd"]
    : ["pointer down", "pointer up"];
}

const PROBE_A = "textRead field-1";

/** A soft letter at the end of what the proxy holds. */
function softLetter(mounted: MountedController, letter: string): void {
  typeIme(mounted, `${mounted.imeInput.value}${letter}`, letter);
}

function hardLetter(
  mounted: MountedController,
  letter: string,
  code: string,
): void {
  const value = `${mounted.imeInput.value}${letter}`;
  physical(mounted, { key: letter, code, value, caret: value.length });
}

/** What a hardware letter puts on the wire, with the read it sends for `token` (null: none). */
function keyMarks(code: string, readToken: string | null): string[] {
  return [
    `key rawKeyDown ${code}`,
    `key char ${code}`,
    ...(readToken === null ? [] : [`textRead ${readToken}`]),
    `key keyUp ${code}`,
  ];
}

/** An input that opens the focus window: a press of a kind, or a Tab. */
interface Opener {
  readonly name: string;
  readonly phone: () => MountedController;
  readonly open: (mounted: MountedController) => void;
  /** What the wire carries for the opener before its probe, and after it. */
  readonly before: readonly string[];
  readonly after: readonly string[];
}

const OPENERS: readonly Opener[] = [
  ...PRESS_KINDS.map((kind): Opener => ({
    name: kind.name,
    phone: kind.phone,
    open: (mounted) => kind.press(mounted, SECOND_TAP),
    before: pressOnly(kind),
    after: [],
  })),
  {
    name: "a Tab",
    phone: PRESS_KINDS[0].phone,
    open: (mounted) => tap(mounted, "Tab", "Tab"),
    // The probe goes behind the Tab's key down, ahead of its release.
    before: ["key rawKeyDown Tab"],
    after: ["key keyUp Tab"],
  },
];

const PAGE_ANSWERS = [
  {
    answer: "the page keeping its focus in A",
    reply: (mounted: MountedController) => pageKeepsFocus(mounted, "a"),
    token: "field-1",
    proxy: "a",
  },
  {
    answer: "the page moving its focus to B",
    reply: pageMovesFocus,
    token: "field-2",
    proxy: "z",
  },
] as const;

describe("the probe after a press or a Tab", () => {
  describe.each(OPENERS)("$name", (opener) => {
    describe.each(PAGE_ANSWERS)("$answer", ({ reply, token, proxy }) => {
      it("sends one probe read of A behind the input, tells nothing, and a soft letter after its answer is an edit of the focused field", () => {
        const mounted = opener.phone();
        const built = mounted.sent.length;
        opener.open(mounted);
        expect(pageFrames(mounted.sent.slice(built))).toEqual([
          ...opener.before,
          PROBE_A,
          ...opener.after,
        ]);
        reply(mounted);
        const answered = mounted.sent.length;
        softLetter(mounted, "b");
        expect(mounted.imeInput.value).toBe(`${proxy}b`);
        expect(pageFrames(mounted.sent.slice(answered))).toEqual([
          `textEdit ${token}`,
        ]);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      });

      it("sends a hardware letter after the answer as its own key and a read of the focused field", () => {
        const mounted = opener.phone();
        opener.open(mounted);
        reply(mounted);
        const answered = mounted.sent.length;
        hardLetter(mounted, "b", "KeyB");
        expect(pageFrames(mounted.sent.slice(answered))).toEqual(
          keyMarks("KeyB", token),
        );
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      });
    });

    it("sends a soft letter made in the window as unbound text, and a hardware letter as its own key, with no probe of their own", () => {
      const mounted = opener.phone();
      const built = mounted.sent.length;
      opener.open(mounted);
      softLetter(mounted, "b");
      hardLetter(mounted, "c", "KeyC");
      expect(pageFrames(mounted.sent.slice(built))).toEqual([
        ...opener.before,
        PROBE_A,
        ...opener.after,
        "text b",
        ...keyMarks("KeyC", null),
      ]);
      expect(readsOf(mounted, built, "field-1")).toHaveLength(1);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it.each(PAGE_ANSWERS)(
      "keeps the letters typed in the window when the probe is answered by $answer: none dropped, nothing told",
      ({ reply }) => {
        const mounted = opener.phone();
        const built = mounted.sent.length;
        opener.open(mounted);
        softLetter(mounted, "b");
        hardLetter(mounted, "c", "KeyC");
        reply(mounted);
        const marks = pageFrames(mounted.sent.slice(built));
        expect(marks).toContain("text b");
        expect(marks).toContain("key char KeyC");
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      },
    );
  });
});

/** The page's answer to the read numbered `seq`: A's text after the key. */
function pageAnswers(
  mounted: MountedController,
  seq: number,
  text: string,
): void {
  mounted.controller.noteTextField(
    field({
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
      appliedSeq: seq,
      sampleSeq: nextSample(),
    }),
  );
}

const LETTER_M = [
  {
    how: "a soft insertion",
    type: (mounted: MountedController): void => softLetter(mounted, "m"),
    reaches: (): string[] => ["text m"],
  },
  {
    how: "a hardware key",
    type: (mounted: MountedController): void =>
      hardLetter(mounted, "m", "KeyM"),
    // Behind held input a hardware letter waits there as text; with nothing
    // held ahead of it, it goes as its own key with no read.
    reaches: (heldAhead: boolean): string[] =>
      heldAhead ? ["text m"] : keyMarks("KeyM", null),
  },
] as const;

describe("a probe that waits behind an earlier read of A", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    it.each(LETTER_M)(
      "$how typed behind the press reaches the wire unbound, the probe goes once x is answered, and its refusal drops nothing and tells nothing",
      ({ type, reaches }) => {
        const mounted = kind.phone();
        const built = mounted.sent.length;
        hardLetter(mounted, "x", "KeyX");
        kind.press(mounted, SECOND_TAP);
        type(mounted);
        const beforeAnswer = mounted.sent.length;
        pageAnswers(mounted, lastRead(mounted), "ax");
        const afterAnswer = pageFrames(mounted.sent.slice(beforeAnswer));
        // The text names no field and the probe only follows the press: either order.
        expect([...afterAnswer].sort()).toEqual(
          [PROBE_A, ...reaches(true)].sort(),
        );
        expect(readsOf(mounted, built, "field-1")).toHaveLength(2);
        pageMovesFocus(mounted);
        const refused = mounted.sent.length;
        softLetter(mounted, "n");
        expect(pageFrames(mounted.sent.slice(refused))).toEqual([
          "textEdit field-2",
        ]);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      },
    );
  });
});

/** The letters a person types after a press, and what B's field shows for each once focus is there. */
const AFTER_REFUSAL = [
  {
    how: "a soft insertion",
    type: (mounted: MountedController): void => softLetter(mounted, "n"),
    wire: ["textEdit field-2"],
  },
  {
    how: "a hardware key",
    type: (mounted: MountedController): void =>
      hardLetter(mounted, "n", "KeyN"),
    wire: keyMarks("KeyN", "field-2"),
  },
] as const;

describe("the press then a letter, with nothing held and with a read pending", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    describe.each([
      { held: "nothing held", pending: false },
      { held: "a read of A pending", pending: true },
    ])("$held", ({ pending }) => {
      describe.each(LETTER_M)("$how", ({ type, reaches }) => {
        it.each(AFTER_REFUSAL)(
          "m reaches the wire unbound, the press makes no read or edit of A but its one probe, and after B's sample $how is identified to B",
          ({ type: typeN, wire }) => {
            const mounted = kind.phone();
            if (pending) hardLetter(mounted, "x", "KeyX");
            const pressAt = mounted.sent.length;
            kind.press(mounted, SECOND_TAP);
            type(mounted);
            if (pending) pageAnswers(mounted, lastRead(mounted), "ax");
            const afterPress = pageFrames(mounted.sent.slice(pressAt));
            for (const mark of reaches(pending))
              expect(afterPress).toContain(mark);
            expect(readsOf(mounted, pressAt, "field-1")).toHaveLength(1);
            expect(
              mounted.sent
                .slice(pressAt)
                .filter(
                  (frame) =>
                    frame.kind === "textEdit" &&
                    frame.targetToken === "field-1",
                ),
            ).toEqual([]);
            pageMovesFocus(mounted);
            const refused = mounted.sent.length;
            typeN(mounted);
            expect(pageFrames(mounted.sent.slice(refused))).toEqual(wire);
            expect(timesTold(mounted.fieldConflicts)).toBe(0);
          },
        );
      });
    });
  });
});

describe("a Tab that moves the page's focus", () => {
  it("sends c and d, typed behind it on a hardware keyboard, as their own keys with no read of field-1, and tells nothing", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    hardLetter(mounted, "b", "KeyB");
    pageAnswers(mounted, lastRead(mounted), "ab");
    const tabAt = mounted.sent.length;
    tap(mounted, "Tab", "Tab");
    hardLetter(mounted, "c", "KeyC");
    hardLetter(mounted, "d", "KeyD");
    pageMovesFocus(mounted);
    expect(pageFrames(mounted.sent.slice(tabAt))).toEqual([
      "key rawKeyDown Tab",
      PROBE_A,
      "key keyUp Tab",
      ...keyMarks("KeyC", null),
      ...keyMarks("KeyD", null),
    ]);
    // b's read and the Tab's probe are the only reads of field-1.
    expect(readsOf(mounted, built, "field-1")).toHaveLength(2);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("sends c, typed behind it with a soft keyboard, as insertText and not an edit of field-1", () => {
    const mounted = PRESS_KINDS[0].phone();
    hardLetter(mounted, "b", "KeyB");
    pageAnswers(mounted, lastRead(mounted), "ab");
    const tabAt = mounted.sent.length;
    tap(mounted, "Tab", "Tab");
    softLetter(mounted, "c");
    expect(pageFrames(mounted.sent.slice(tabAt))).toEqual([
      "key rawKeyDown Tab",
      PROBE_A,
      "key keyUp Tab",
      "text c",
    ]);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });
});

describe("what a window refuses", () => {
  it.each(OPENERS)(
    "a soft deletion made in the window after $name is refused and told once",
    (opener) => {
      const mounted = opener.phone();
      const built = mounted.sent.length;
      opener.open(mounted);
      mounted.imeInput.value = "";
      mounted.imeInput.setSelectionRange(0, 0);
      fireEvent(mounted.imeInput, insert("", "deleteContentBackward"));
      expect(readsOf(mounted, built, "field-1")).toHaveLength(1);
      expect(
        mounted.sent
          .slice(built)
          .filter(
            (frame) => frame.kind === "textEdit" || frame.kind === "insertText",
          ),
      ).toEqual([]);
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    },
  );
});

describe("a refusal on the live stream that no press caused", () => {
  it("sends the hardware letters held behind x's refused read as their own keys with no read of field-1, and tells nothing", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    hardLetter(mounted, "x", "KeyX");
    const xRead = lastRead(mounted);
    hardLetter(mounted, "y", "KeyY");
    // y waits behind x's unanswered read.
    expect(pageFrames(mounted.sent.slice(built))).toEqual(
      keyMarks("KeyX", "field-1"),
    );
    mounted.controller.noteTextField(fieldB({ refusedSeq: xRead }));
    expect(pageFrames(mounted.sent.slice(built))).toEqual([
      ...keyMarks("KeyX", "field-1"),
      ...keyMarks("KeyY", null),
    ]);
    expect(readsOf(mounted, built, "field-1")).toHaveLength(1);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("control: a refused soft textEdit is still told once, and typing after it names B", () => {
    const mounted = PRESS_KINDS[0].phone();
    const built = mounted.sent.length;
    softLetter(mounted, "x");
    const edit = mounted.sent.findLast((frame) => frame.kind === "textEdit");
    if (edit?.kind !== "textEdit") throw new Error("x sent no edit");
    mounted.controller.noteTextField(fieldB({ refusedSeq: edit.editSeq }));
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
    softLetter(mounted, "y");
    expect(pageFrames(mounted.sent.slice(built))).toEqual([
      "textEdit field-1",
      "textEdit field-2",
    ]);
  });
});

describe("a press on a blank part of the page", () => {
  it.each(PRESS_KINDS)(
    "$name: letters typed in the window reach A, and once the probe is answered typing is identified to A again",
    (kind) => {
      const mounted = kind.phone();
      const built = mounted.sent.length;
      kind.press(mounted, SECOND_TAP);
      softLetter(mounted, "b");
      hardLetter(mounted, "c", "KeyC");
      pageKeepsFocus(mounted, "abc");
      softLetter(mounted, "d");
      expect(pageFrames(mounted.sent.slice(built))).toEqual([
        ...pressOnly(kind),
        PROBE_A,
        "text b",
        ...keyMarks("KeyC", null),
        "textEdit field-1",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    },
  );
});

/** The pointer entry points the access gate guards. */
const ENTRIES = [
  { name: "a mouse", kind: PRESS_KINDS[0], id: 1, pointerType: "mouse" },
  { name: "a pen", kind: PRESS_KINDS[0], id: 3, pointerType: "pen" },
  {
    name: "a translated touch",
    kind: PRESS_KINDS[0],
    id: 2,
    pointerType: "touch",
  },
  { name: "a native touch", kind: PRESS_KINDS[1], id: 9, pointerType: "touch" },
] as const;

interface Entry {
  readonly kind: PressKind;
  readonly id: number;
  readonly pointerType: string;
}

function contact(
  mounted: MountedController,
  entry: Entry,
  phase: "down" | "up",
  id: number,
): void {
  const init = {
    pointerId: id,
    pointerType: entry.pointerType,
    isPrimary: id === entry.id,
    clientX: TAP.clientX,
    clientY: TAP.clientY,
    button: 0,
    buttons: phase === "down" ? 1 : 0,
    detail: 1,
  };
  if (phase === "down") fireEvent.pointerDown(mounted.overlay, init);
  else fireEvent.pointerUp(mounted.overlay, init);
}

const ACCESS_HOLDS = ["navigation", "none"] as const;

const NEXT_LETTERS = [
  {
    how: "a soft insertion",
    type: (mounted: MountedController): void => softLetter(mounted, "k"),
  },
  {
    how: "a hardware key",
    type: (mounted: MountedController): void =>
      hardLetter(mounted, "k", "KeyK"),
  },
] as const;

/** After access returns: the letter is refused and told once, nothing of it reaches the wire. */
function expectLetterRefusedOnce(world: ScheduleWorld): void {
  expect(wireOf(world).filter((frame) => carriesCharacter(frame, "k"))).toEqual(
    [],
  );
  expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
}

describe("a press the access gate refuses is a lost press", () => {
  describe.each(ACCESS_HOLDS)("access %s", (access) => {
    describe.each(ENTRIES)("$name", (entry) => {
      it.each(NEXT_LETTERS)(
        "down and up during the hold: $how after access returns is refused and told once, and a fresh press restores typing",
        ({ type }) => {
          const world = newWorld(entry.kind, "honoured");
          const { mounted } = world;
          mounted.controller.setInputAccess(access);
          contact(mounted, entry, "down", entry.id);
          contact(mounted, entry, "up", entry.id);
          mounted.controller.setInputAccess("all");
          type(mounted);
          settle(world);
          expect(pointersOf(world)).toEqual([]);
          expectLetterRefusedOnce(world);
          expectFreshPressRestoresTyping(world);
        },
      );

      it.each(NEXT_LETTERS)(
        "control, down before the hold and up during it: the press had reached the page, so $how after access returns goes and nothing is told",
        ({ type }) => {
          const world = newWorld(entry.kind, "honoured");
          const { mounted } = world;
          contact(mounted, entry, "down", entry.id);
          mounted.controller.setInputAccess(access);
          contact(mounted, entry, "up", entry.id);
          mounted.controller.setInputAccess("all");
          type(mounted);
          settle(world);
          expect(pointersOf(world)).toEqual(["B"]);
          expect(
            wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
          ).not.toEqual([]);
          expect(timesTold(mounted.fieldConflicts)).toBe(0);
        },
      );
    });

    it.each(NEXT_LETTERS)(
      "a second finger down and up during the hold records nothing more: $how is told once, and one fresh press restores typing",
      ({ type }) => {
        const [, , , entry] = ENTRIES;
        const world = newWorld(entry.kind, "honoured");
        const { mounted } = world;
        mounted.controller.setInputAccess(access);
        contact(mounted, entry, "down", entry.id);
        contact(mounted, entry, "down", entry.id + 1);
        contact(mounted, entry, "up", entry.id + 1);
        contact(mounted, entry, "up", entry.id);
        mounted.controller.setInputAccess("all");
        type(mounted);
        settle(world);
        expectLetterRefusedOnce(world);
        expectFreshPressRestoresTyping(world);
      },
    );
  });
});

const FOCUS_EVENTS: readonly NamedEvent[] = [
  "letter",
  "imeLetter",
  "pressB",
  "nontext",
  "answer",
  "sampleB",
  "heldPicture",
  "pictureBack",
];

/**
 * Orders of live presses, Tabs, typing, the page's answers and a held picture
 * (access `navigation`, then back). A held picture is always given back.
 */
function focusOrders(): NamedEvent[][] {
  const before: ReadonlyArray<readonly [NamedEvent, NamedEvent]> = [
    ["heldPicture", "pictureBack"],
    ["pressB", "sampleB"],
    ["letter", "answer"],
    ["imeLetter", "answer"],
  ];
  return [3, 4, 5]
    .flatMap((size) => subsetsOf(FOCUS_EVENTS, size))
    .filter(
      (subset) =>
        (subset.includes("pressB") || subset.includes("nontext")) &&
        subset.includes("heldPicture") === subset.includes("pictureBack") &&
        (!subset.includes("answer") ||
          subset.includes("letter") ||
          subset.includes("imeLetter")) &&
        (!subset.includes("sampleB") || subset.includes("pressB")) &&
        !(subset.includes("letter") && subset.includes("imeLetter")),
    )
    .flatMap((subset) =>
      validOrders(
        subset,
        before.filter(
          ([earlier, later]) =>
            subset.includes(earlier) && subset.includes(later),
        ),
        () => true,
      ),
    );
}

/**
 * Between a press that landed, or a Tab, and the page's answer to its probe,
 * nothing is an edit or a read of A other than the probe itself.
 */
function expectProbeWindowsQuiet(world: ScheduleWorld): void {
  const wire = wireOf(world);
  const probeFrames = new Set(focusProbesOf(wire));
  const inputs = parseWire(wire).units.filter(
    (unit) =>
      (isPress(unit.input) && unit.focuses) || unit.identity === "nontext:Tab",
  );
  for (const input of inputs) {
    const probeAt = wire.findIndex(
      (frame, index) => index >= input.end && probeFrames.has(frame),
    );
    // A press that landed or a Tab on a mirrored field is always probed.
    expect(probeAt).toBeGreaterThanOrEqual(0);
    const probe = wire[probeAt];
    if (probe.kind !== "textRead") throw new Error("a probe is a read");
    const answer = world.answers.find(
      (reply) =>
        reply.at > probeAt &&
        (reply.applied >= probe.editSeq || reply.refused === probe.editSeq),
    );
    const window = wire.slice(input.end + 1, answer?.at ?? wire.length);
    expect(
      window.filter(
        (frame) =>
          frame.kind === "textEdit" ||
          (frame.kind === "textRead" && !probeFrames.has(frame)),
      ),
    ).toEqual([]);
  }
}

describe("the focus window across orders of presses, Tabs, typing and a held picture", () => {
  it.each(
    PRESS_KINDS.flatMap((kind) =>
      orderRows(focusOrders()).map(
        ({
          name,
          order,
        }): {
          readonly name: string;
          readonly kind: PressKind;
          readonly order: readonly NamedEvent[];
        } => ({ name: `${kind.name} · ${name}`, kind, order }),
      ),
    ),
  )("$name", ({ kind, order }) => {
    const run = runSchedule(kind, "honoured", order);
    expectOneOrder(order, run);
    expectProbeWindowsQuiet(run.world);
  });
});

describe("a probe held behind a read the page then refuses", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    it.each(LETTER_M)(
      "$how typed behind the held probe reaches the wire unbound, never an edit or read of A, a fresh probe goes after the refusal, and its answer closes the window",
      ({ type }) => {
        const mounted = kind.phone();
        const built = mounted.sent.length;
        hardLetter(mounted, "x", "KeyX");
        const xRead = lastRead(mounted);
        kind.press(mounted, SECOND_TAP);
        // The probe waits behind x's read; m waits behind the probe.
        type(mounted);
        const held = pageFrames(mounted.sent.slice(built));
        expect(held).toEqual([
          ...keyMarks("KeyX", "field-1"),
          ...pressOnly(kind),
        ]);
        // The page's script moved focus before the press: x's read is refused.
        mounted.controller.noteTextField(fieldB({ refusedSeq: xRead }));
        const refused = pageFrames(mounted.sent.slice(built + held.length));
        // m goes as text, and the first probe's replacement names B.
        expect(refused).toEqual(["text m", "textRead field-2"]);
        expect(readsOf(mounted, built + held.length, "field-1")).toEqual([]);
        expect(
          mounted.sent
            .slice(built + held.length)
            .filter((frame) => frame.kind === "textEdit"),
        ).toEqual([]);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
        // The page answers the fresh probe from B: the window closes and typing names B.
        const probe = lastRead(mounted);
        mounted.controller.noteTextField(fieldB({ appliedSeq: probe }));
        const answered = mounted.sent.length;
        softLetter(mounted, "n");
        expect(pageFrames(mounted.sent.slice(answered))).toEqual([
          "textEdit field-2",
        ]);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      },
    );
  });
});

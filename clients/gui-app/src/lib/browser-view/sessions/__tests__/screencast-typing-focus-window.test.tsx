import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MountedController } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  PRESS_KINDS,
  SECOND_TAP,
  fieldB,
  hardLetter,
  keyMarks,
  lastRead,
  nextSample,
  pageKeepsFocus,
  pageMovesFocus,
  readsOf,
  softLetter,
  TAP,
  carriesCharacter,
  expectFreshPressRestoresTyping,
  field,
  newWorld,
  isPress,
  expectOneOrder,
  answerCovers,
  focusProbesOf,
  sentOperations,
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
  tap,
  timesTold,
  type PressKind,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** What the page receives for a press, without its probe. */
function pressOnly(kind: PressKind): string[] {
  return kind.native
    ? ["pointer touchStart", "pointer touchEnd"]
    : ["pointer down", "pointer up"];
}

const PROBE_A = "textRead field-1";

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
    reaches: ["text m"],
  },
  {
    how: "a hardware key",
    type: (mounted: MountedController): void =>
      hardLetter(mounted, "m", "KeyM"),
    // With nothing unsent ahead of it, a hardware letter goes as its own key
    // with no read, whether or not an earlier read of A is still unanswered.
    reaches: keyMarks("KeyM", null),
  },
] as const;

describe("a probe sent behind an earlier read of A", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    it.each(LETTER_M)(
      "$how typed behind the press reaches the wire unbound, the probe is on the wire before x is answered, and its refusal drops nothing and tells nothing",
      ({ type, reaches }) => {
        const mounted = kind.phone();
        const built = mounted.sent.length;
        hardLetter(mounted, "x", "KeyX");
        const xRead = lastRead(mounted);
        kind.press(mounted, SECOND_TAP);
        type(mounted);
        // The probe goes behind x's sent read, ahead of the letter.
        expect(pageFrames(mounted.sent.slice(built))).toEqual([
          ...keyMarks("KeyX", "field-1"),
          ...pressOnly(kind),
          PROBE_A,
          ...reaches,
        ]);
        expect(lastRead(mounted)).not.toBe(xRead);
        const beforeAnswer = mounted.sent.length;
        pageAnswers(mounted, xRead, "ax");
        expect(mounted.sent.length).toBe(beforeAnswer);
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
            const xRead = pending ? lastRead(mounted) : null;
            const pressAt = mounted.sent.length;
            kind.press(mounted, SECOND_TAP);
            type(mounted);
            if (xRead !== null) {
              pageAnswers(mounted, xRead, "ax");
              // x's answer leaves the press's window open: q is still unbound.
              const answered = mounted.sent.length;
              softLetter(mounted, "q");
              expect(pageFrames(mounted.sent.slice(answered))).toEqual([
                "text q",
              ]);
            }
            const afterPress = pageFrames(mounted.sent.slice(pressAt));
            for (const mark of reaches) expect(afterPress).toContain(mark);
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

    describe.each([ENTRIES[2], ENTRIES[3]])("$name", (entry) => {
      it.each(NEXT_LETTERS)(
        "a second finger down and up during the hold is no tap: $how after access returns reaches the page and nothing is told",
        ({ type }) => {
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
          expect(pointersOf(world)).toEqual([]);
          expect(
            wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
          ).not.toEqual([]);
          expect(timesTold(mounted.fieldConflicts)).toBe(0);
        },
      );
    });
  });
});

/** The entry's finger, already down, travels past the tap slop and lifts there. */
function swipeAndLift(mounted: MountedController, entry: Entry): void {
  const init = {
    pointerId: entry.id,
    pointerType: entry.pointerType,
    isPrimary: true,
    clientX: TAP.clientX + 40,
    clientY: TAP.clientY,
    button: 0,
    detail: 1,
  };
  fireEvent.pointerMove(mounted.overlay, { ...init, buttons: 1 });
  fireEvent.pointerUp(mounted.overlay, { ...init, buttons: 0 });
}

describe("a touch the access gate refuses is judged at its lift", () => {
  const TOUCHES = [ENTRIES[2], ENTRIES[3]] as const;
  const GESTURES = [
    {
      gesture: "a swipe",
      play: (mounted: MountedController, entry: Entry): void => {
        contact(mounted, entry, "down", entry.id);
        swipeAndLift(mounted, entry);
      },
    },
    {
      gesture: "a cancel",
      play: (mounted: MountedController, entry: Entry): void => {
        contact(mounted, entry, "down", entry.id);
        fireEvent.pointerCancel(mounted.overlay, {
          pointerId: entry.id,
          pointerType: entry.pointerType,
          isPrimary: true,
        });
      },
    },
  ] as const;

  describe.each(ACCESS_HOLDS)("access %s", (access) => {
    describe.each(TOUCHES)("$name", (entry) => {
      it.each(GESTURES)(
        "$gesture during the hold is no tap: k after access returns reaches the page and nothing is told",
        ({ play }) => {
          const world = newWorld(entry.kind, "honoured");
          const { mounted } = world;
          mounted.controller.setInputAccess(access);
          play(mounted, entry);
          mounted.controller.setInputAccess("all");
          softLetter(mounted, "k");
          settle(world);
          expect(pointersOf(world)).toEqual([]);
          expect(
            wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
          ).not.toEqual([]);
          expect(timesTold(mounted.fieldConflicts)).toBe(0);
        },
      );

      it("a finger refused at the down whose lift comes after access returned is judged at its lift: in place it is a lost press, told once", () => {
        const world = newWorld(entry.kind, "honoured");
        const { mounted } = world;
        mounted.controller.setInputAccess(access);
        contact(mounted, entry, "down", entry.id);
        mounted.controller.setInputAccess("all");
        contact(mounted, entry, "up", entry.id);
        softLetter(mounted, "k");
        settle(world);
        expectLetterRefusedOnce(world);
      });

      it("a finger refused at the down that swipes after access returned and then lifts is no tap: k reaches the page and nothing is told", () => {
        const world = newWorld(entry.kind, "honoured");
        const { mounted } = world;
        mounted.controller.setInputAccess(access);
        contact(mounted, entry, "down", entry.id);
        mounted.controller.setInputAccess("all");
        swipeAndLift(mounted, entry);
        softLetter(mounted, "k");
        settle(world);
        expect(
          wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
        ).not.toEqual([]);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      });

      it("a second finger landing after access returned, while the refused first is still down, is refused too: the page gets no touch and nothing is told", () => {
        const world = newWorld(entry.kind, "honoured");
        const { mounted } = world;
        mounted.controller.setInputAccess(access);
        contact(mounted, entry, "down", entry.id);
        mounted.controller.setInputAccess("all");
        contact(mounted, entry, "down", entry.id + 1);
        contact(mounted, entry, "up", entry.id + 1);
        contact(mounted, entry, "up", entry.id);
        softLetter(mounted, "k");
        settle(world);
        expect(pointersOf(world)).toEqual([]);
        expect(
          wireOf(world).filter(
            (frame) => frame.kind === "pointer" && frame.type !== "wheel",
          ),
        ).toEqual([]);
        expect(
          wireOf(world).filter((frame) => carriesCharacter(frame, "k")),
        ).not.toEqual([]);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
      });
    });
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
  inputs.forEach((input, at) => {
    const nextStart = inputs.at(at + 1)?.start ?? wire.length;
    const probeAt = wire.findIndex(
      (frame, index) =>
        index > input.start && index < nextStart && probeFrames.has(frame),
    );
    // A press that landed or a Tab on a mirrored field is probed before the
    // next press or Tab begins.
    expect(probeAt).toBeGreaterThanOrEqual(0);
    const operation = sentOperations(wire).find(
      (sent) => sent.index === probeAt,
    );
    if (operation === undefined) throw new Error("a probe is a sent read");
    // An answer credits the probe only as the host would.
    const answer = world.answers.find((reply) =>
      answerCovers(world, reply, operation),
    );
    const window = wire.slice(input.end + 1, answer?.at ?? wire.length);
    expect(
      window.filter(
        (frame) =>
          frame.kind === "textEdit" ||
          (frame.kind === "textRead" && !probeFrames.has(frame)),
      ),
    ).toEqual([]);
  });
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
    expectProbeWindowsQuiet(run.world);
    expectOneOrder(order, run);
  });
});

describe("a probe on the wire when the page refuses the read ahead of it", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    it.each(LETTER_M)(
      "$how typed behind the probe reaches the wire at once, never an edit or read of A, a fresh probe goes after the refusal, and its answer closes the window",
      ({ type, reaches }) => {
        const mounted = kind.phone();
        const built = mounted.sent.length;
        hardLetter(mounted, "x", "KeyX");
        const xRead = lastRead(mounted);
        kind.press(mounted, SECOND_TAP);
        type(mounted);
        const sentSoFar = mounted.sent.length;
        expect(pageFrames(mounted.sent.slice(built))).toEqual([
          ...keyMarks("KeyX", "field-1"),
          ...pressOnly(kind),
          PROBE_A,
          ...reaches,
        ]);
        // The page's script moved focus before the press: x's read is refused,
        // which drops the probe behind it at the host.
        mounted.controller.noteTextField(fieldB({ refusedSeq: xRead }));
        expect(pageFrames(mounted.sent.slice(sentSoFar))).toEqual([
          "textRead field-2",
        ]);
        // After the press, A saw its probe and nothing else.
        const pressAt = mounted.sent.findLastIndex(
          (frame) => frame.kind === "pointer",
        );
        expect(
          mounted.sent
            .slice(pressAt)
            .filter(
              (frame) =>
                frame.kind === "textEdit" ||
                (frame.kind === "textRead" && frame.targetToken === "field-1"),
            ),
        ).toHaveLength(1);
        expect(timesTold(mounted.fieldConflicts)).toBe(0);
        // The page answers the fresh probe from B: the window closes and typing names B.
        mounted.controller.noteTextField(
          fieldB({ appliedSeq: lastRead(mounted) }),
        );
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

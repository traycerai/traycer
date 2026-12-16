import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import {
  pageDialog,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  PRESS_KINDS,
  field,
  nativeTap,
  coarsePointer,
  press,
  typeIme,
  unarmedDesktop,
  SCHEDULE_ACTIONS,
  pageMovesFocus,
  singlePressMarks,
  SECOND_TAP,
  TAP,
  carriesCharacter,
  deliverSample,
  expectFreshPressRestoresTyping,
  fieldB,
  focusProbesOf,
  hardLetter,
  lastRead,
  newWorld,
  nativeTouchPhone,
  pageFrames,
  requestReload,
  runSteps,
  samplesFor,
  settle,
  softLetter,
  tap,
  timesTold,
  wireOf,
  type PressKind,
  type ScheduleWorld,
  type WorldStep,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** The two ways a person types: a soft insertion or a hardware key. */
const KEYBOARDS = [
  {
    how: "soft",
    type: softLetter,
  },
  {
    how: "hardware",
    type: (mounted: MountedController, letter: string): void =>
      hardLetter(mounted, letter, `Key${letter.toUpperCase()}`),
  },
] as const;

const NATIVE_AND_TRANSLATED = [PRESS_KINDS[0], PRESS_KINDS[1]] as const;

function reachesWire(
  frames: readonly BrowserScreencastClientFrame[],
  letter: string,
): boolean {
  return frames.some((frame) => carriesCharacter(frame, letter));
}

/** A primary finger, without its phase, place and buttons. */
const FINGER = {
  pointerId: 9,
  pointerType: "touch",
  isPrimary: true,
  clientY: TAP.clientY,
  button: 0,
  detail: 1,
} as const;

describe("a probe is only ever a read", () => {
  const dialogOpenAndClosed: WorldStep = ({ mounted }) => {
    mounted.controller.setActiveDialog(pageDialog(1));
    mounted.controller.setActiveDialog(null);
  };
  const displacedByAnotherViewer: WorldStep = ({ mounted }) => {
    mounted.controller.noteArmDisplaced();
  };
  const EDGES: ReadonlyArray<{
    readonly edge: string;
    readonly steps: readonly WorldStep[];
  }> = [
    { edge: "a same-document URL update", steps: ["urlUpdate"] },
    {
      edge: "access narrowing and return",
      steps: ["heldPicture", "pictureBack"],
    },
    { edge: "a redial", steps: ["reconnect"] },
    {
      edge: "an arm displaced by another viewer",
      steps: [displacedByAnotherViewer],
    },
    { edge: "a page dialog opened and closed", steps: [dialogOpenAndClosed] },
    { edge: "a navigation command", steps: [requestReload] },
  ];

  describe.each(PRESS_KINDS)("$name", (kind) => {
    it.each(EDGES)(
      "x's read pending, a tap at B, then $edge before x is answered: nothing after the press is a select or an edit",
      ({ steps }) => {
        const world = newWorld(kind, "honoured");
        runSteps(world, ["letterX", "pressB"]);
        const pressed = wireOf(world).length;
        runSteps(world, [...steps, "answer"]);
        const after = wireOf(world).slice(pressed);
        expect(
          after.filter(
            (frame) => frame.kind === "textSelect" || frame.kind === "textEdit",
          ),
        ).toEqual([]);
        expect(focusProbesOf(wireOf(world))).not.toEqual([]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );
  });
});

describe("an answer settles only what was on the wire before it", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    it("a probe made while handling the declined first sample is not closed by that sample's refusal: s goes as text, and B's refusal of the probe loses nothing", () => {
      const world = newWorld(kind, "declined");
      runSteps(world, ["reconnect", "pressB", "grant", "sampleA"]);
      softLetter(world.mounted, "s");
      const typed = wireOf(world);
      expect(pageFrames(typed.slice(-2))).toEqual([
        "textRead field-1",
        "text s",
      ]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      runSteps(world, ["sampleB"]);
      expect(pageFrames(wireOf(world))).toEqual(pageFrames(typed));
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    });

    it("two Tabs after a tap, then B's sample refusing the first probe: the window stays open until the latest probe is answered", () => {
      const mounted = kind.phone();
      hardLetter(mounted, "x", "KeyX");
      kind.press(mounted, SECOND_TAP);
      const first = lastRead(mounted);
      tap(mounted, "Tab", "Tab");
      tap(mounted, "Tab", "Tab");
      mounted.controller.noteTextField(fieldB({ refusedSeq: first }));
      const refused = mounted.sent.length;
      softLetter(mounted, "k");
      expect(pageFrames(mounted.sent.slice(refused))).toEqual(["text k"]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
      mounted.controller.noteTextField(
        fieldB({ appliedSeq: lastRead(mounted) }),
      );
      const closed = mounted.sent.length;
      softLetter(mounted, "n");
      expect(pageFrames(mounted.sent.slice(closed))).toEqual([
        "textEdit field-2",
      ]);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });
  });
});

describe("window text names no field", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    describe.each(KEYBOARDS)("$how m", ({ type }) => {
      it("typed behind a tap with x's read pending, it reaches the wire when the page updates its URL before x is answered, and nothing is told", () => {
        const world = newWorld(kind, "honoured");
        runSteps(world, ["urlUpdate", "letterX", "pressB"]);
        type(world.mounted, "m");
        runSteps(world, ["urlUpdate", "answer"]);
        expect(reachesWire(wireOf(world), "m")).toBe(true);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      });
    });

    // After the redial, `urlUpdate` reports where the page is and then
    // updates it in place, so the update is one the controller hears.
    it.each(KEYBOARDS)(
      "held for the grant behind a tap and a redial, a $how m survives a same-document URL update and goes as text once A's declined sample comes",
      ({ type }) => {
        const world = newWorld(kind, "declined");
        runSteps(world, ["pressB", "reconnect"]);
        type(world.mounted, "m");
        runSteps(world, ["urlUpdate", "grant", "sampleA"]);
        expect(
          pageFrames(wireOf(world)).filter((mark) => mark === "text m"),
        ).toHaveLength(1);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );

    it.each(KEYBOARDS)(
      "control: the same $how m held across a load is dropped and told once",
      ({ type }) => {
        const world = newWorld(kind, "declined");
        runSteps(world, ["urlUpdate", "pressB", "reconnect"]);
        type(world.mounted, "m");
        world.mounted.controller.noteNavState(
          "https://example.test/load",
          true,
        );
        runSteps(world, ["grant", "sampleA"]);
        expect(reachesWire(wireOf(world), "m")).toBe(false);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
      },
    );

    it("a hardware Backspace and a soft letter held for the grant both reach the wire after a URL update, and are neither claimed nor told", () => {
      const world = newWorld(kind, "honoured");
      runSteps(world, ["pressB", "reconnect"]);
      tap(world.mounted, "Backspace", "Backspace");
      softLetter(world.mounted, "m");
      runSteps(world, ["urlUpdate", "grant", "sampleA"]);
      expect(pageFrames(wireOf(world)).slice(-3)).toEqual([
        "key rawKeyDown Backspace",
        "key keyUp Backspace",
        "text m",
      ]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    });
  });
});

describe("the window closes only on its probe's answer or when its field stops being mirrored", () => {
  describe.each(PRESS_KINDS)("$name", (kind) => {
    describe.each(["declined", "honoured"] as const)(
      "the host %s the resume",
      (answer) => {
        it.each(KEYBOARDS)(
          "a tap, a redial and a $how k before the grant: the first sample names field 2, k goes as text behind a probe of field 2",
          ({ type }) => {
            const world = newWorld(kind, answer);
            runSteps(world, ["pressB", "reconnect"]);
            type(world.mounted, "k");
            runSteps(world, ["grant"]);
            deliverSample(
              world,
              samplesFor(world, {
                targetToken: "field-2",
                text: "z",
                selectionStart: 1,
                selectionEnd: 1,
                appliedSeq: 0,
                refusedSeq: answer === "declined" ? 1 : null,
              }),
            );
            expect(pageFrames(wireOf(world)).slice(-2)).toEqual([
              "textRead field-2",
              "text k",
            ]);
            expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
          },
        );
      },
    );

    it("a sample whose field is not mirrored closes the window: once the page's script focuses A again, a letter is A's edit with no probe first", () => {
      const world = newWorld(kind, "honoured");
      runSteps(world, ["pressB", "reconnect"]);
      softLetter(world.mounted, "k");
      runSteps(world, ["grant"]);
      deliverSample(
        world,
        samplesFor(world, {
          mode: "keys",
          targetToken: "field-2",
          text: "",
          appliedSeq: 0,
        }),
      );
      expect(pageFrames(wireOf(world)).at(-1)).toBe("text k");
      deliverSample(world, samplesFor(world, { text: "", appliedSeq: 0 }));
      const refocused = wireOf(world).length;
      softLetter(world.mounted, "n");
      expect(pageFrames(wireOf(world).slice(refocused))).toEqual([
        "textEdit field-1",
      ]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    });

    it("an arm displaced by another viewer after a tap: the letter goes as text behind a fresh arm, and a probe of A follows", () => {
      const world = newWorld(kind, "honoured");
      runSteps(world, ["pressB"]);
      world.mounted.controller.noteArmDisplaced();
      softLetter(world.mounted, "k");
      settle(world);
      expect(pageFrames(wireOf(world)).slice(-3)).toEqual([
        "arm",
        "text k",
        "textRead field-1",
      ]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    });
  });
});

describe("a Tab held for the grant", () => {
  it.each(KEYBOARDS)(
    "stays held across a same-document URL update and goes in its order: a $how k after it reaches the next field, and nothing is told",
    ({ type }) => {
      const world = newWorld(PRESS_KINDS[0], "honoured");
      runSteps(world, [
        "urlUpdate",
        "reconnect",
        "urlUpdate",
        "nontext",
        "urlUpdate",
        "grant",
        "sampleA",
      ]);
      expect(pageFrames(wireOf(world))).toEqual([
        "key rawKeyDown Tab",
        "textRead field-1",
        "key keyUp Tab",
      ]);
      pageMovesFocus(world.mounted);
      type(world.mounted, "k");
      const typed = wireOf(world).slice(3);
      const fields = typed.flatMap((frame) =>
        frame.kind === "textEdit" || frame.kind === "textRead"
          ? [frame.targetToken]
          : [],
      );
      expect(new Set(fields)).toEqual(new Set(["field-2"]));
      expect(reachesWire(typed, "k")).toBe(true);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    },
  );
});

describe("a Tab held for the grant is a press", () => {
  const EDGES: ReadonlyArray<{
    readonly edge: string;
    readonly lose: (world: ScheduleWorld) => void;
  }> = [
    {
      edge: "a load",
      lose: ({ mounted }) => {
        mounted.controller.noteNavState("https://example.test/next", true);
      },
    },
    { edge: "a loss of the arm", lose: SCHEDULE_ACTIONS.reconnect },
  ];

  describe.each(EDGES)("$edge", ({ lose }) => {
    it.each(KEYBOARDS)(
      "a Tab held behind a redial, then the edge, then a $how k: no Tab reaches the page, k is refused and told once, and one fresh press restores typing",
      ({ type }) => {
        const world = newWorld(PRESS_KINDS[0], "honoured");
        runSteps(world, ["urlUpdate", "reconnect", "urlUpdate", "nontext"]);
        lose(world);
        type(world.mounted, "k");
        runSteps(world, ["grant", "sampleA"]);
        const wire = wireOf(world);
        expect(
          wire.filter(
            (frame) => frame.kind === "keyboard" && frame.code === "Tab",
          ),
        ).toEqual([]);
        expect(reachesWire(wire, "k")).toBe(false);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
        expectFreshPressRestoresTyping(world);
      },
    );
  });
});

function finger(
  mounted: MountedController,
  phase: "down" | "move" | "up",
  clientX: number,
): void {
  const init = { ...FINGER, clientX, buttons: phase === "up" ? 0 : 1 };
  if (phase === "down") fireEvent.pointerDown(mounted.overlay, init);
  else if (phase === "move") fireEvent.pointerMove(mounted.overlay, init);
  else fireEvent.pointerUp(mounted.overlay, init);
}

describe("a native finger with nothing painted", () => {
  function unpainted(): MountedController {
    const mounted = nativeTouchPhone();
    mounted.controller.setVisible(true);
    mounted.controller.retirePresentedFrame();
    return mounted;
  }

  it("that swipes and lifts is no lost press: k after it is an edit, and nothing is told", () => {
    const mounted = unpainted();
    const built = mounted.sent.length;
    finger(mounted, "down", TAP.clientX);
    finger(mounted, "move", TAP.clientX + 40);
    finger(mounted, "up", TAP.clientX + 40);
    softLetter(mounted, "k");
    expect(pageFrames(mounted.sent.slice(built))).toEqual(["textEdit field-1"]);
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("control: lifting where it landed is a lost press, and k is told once", () => {
    const mounted = unpainted();
    const built = mounted.sent.length;
    finger(mounted, "down", TAP.clientX);
    finger(mounted, "up", TAP.clientX);
    softLetter(mounted, "k");
    expect(pageFrames(mounted.sent.slice(built))).toEqual([]);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });
});

describe("a finger abandoned while the gate holds back its moves", () => {
  describe.each(NATIVE_AND_TRANSLATED)("$name", (kind: PressKind) => {
    function abandoned(moves: boolean): MountedController {
      const mounted = kind.phone();
      finger(mounted, "down", TAP.clientX);
      mounted.controller.setInputAccess("navigation");
      if (moves) finger(mounted, "move", TAP.clientX + 40);
      mounted.controller.abandonPointers();
      mounted.controller.setInputAccess("all");
      softLetter(mounted, "k");
      return mounted;
    }

    it("that moved past the slop was a swipe: k after access returns is an edit, and nothing is told", () => {
      const mounted = abandoned(true);
      expect(
        mounted.sent.filter((frame) => frame.kind === "textEdit"),
      ).toHaveLength(1);
      expect(timesTold(mounted.fieldConflicts)).toBe(0);
    });

    it("control: one that did not move was a press, so k is told once", () => {
      const mounted = abandoned(false);
      expect(mounted.sent.filter((frame) => frame.kind === "textEdit")).toEqual(
        [],
      );
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
    });
  });
});

describe("held text shares the fate of the press it follows", () => {
  const ANSWERED_PRESS_KINDS = [PRESS_KINDS[0], PRESS_KINDS[2]] as const;

  /** x in A with its read pending, y held behind it, a tap at B, then m behind the tap. */
  function typedBehindATap(
    kind: PressKind,
    type: (mounted: MountedController, letter: string) => void,
  ): ScheduleWorld {
    const world = newWorld(kind, "honoured");
    runSteps(world, ["urlUpdate", "letterX"]);
    hardLetter(world.mounted, "y", "KeyY");
    runSteps(world, ["pressB"]);
    type(world.mounted, "m");
    return world;
  }

  describe.each(ANSWERED_PRESS_KINDS)("$name", (kind) => {
    it.each(KEYBOARDS)(
      "a URL update before x is answered keeps a $how m behind the press: the press, its probe and m go in order, with no claim, and nothing is told",
      ({ type }) => {
        const world = typedBehindATap(kind, type);
        runSteps(world, ["urlUpdate", "answer"]);
        settle(world);
        expect(pageFrames(wireOf(world))).toEqual([
          "key rawKeyDown KeyX",
          "key char KeyX",
          "textRead field-1",
          "key keyUp KeyX",
          "textEdit field-1",
          ...singlePressMarks(kind),
          "textRead field-1",
          "text m",
        ]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );

    it.each(KEYBOARDS)(
      "a sample naming another field while the press is held keeps a $how m behind it: m goes after the press, and only y's own loss is told",
      ({ type }) => {
        const world = typedBehindATap(kind, type);
        world.mounted.controller.noteTextField(fieldB({ sampleSeq: 900 }));
        settle(world);
        const wire = wireOf(world);
        const pressed = wire.findLastIndex((frame) => frame.kind === "pointer");
        const typed = wire.findIndex((frame) => carriesCharacter(frame, "m"));
        expect(typed).toBeGreaterThan(pressed);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
      },
    );
  });

  it.each(KEYBOARDS)(
    "control: where the carry drops a native touch at the update, the press is a lost press and a $how m behind it is refused and told once",
    ({ type }) => {
      const world = typedBehindATap(PRESS_KINDS[1], type);
      runSteps(world, ["urlUpdate", "answer"]);
      settle(world);
      expect(reachesWire(wireOf(world), "m")).toBe(false);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    },
  );
});

describe("a Tab held behind typing stays held across a same-document URL update", () => {
  it.each(KEYBOARDS)(
    "c's edit, the Tab with its probe, then $how d and e as unbound text, in order, and nothing is told",
    ({ type }) => {
      const world = newWorld(PRESS_KINDS[0], "honoured");
      runSteps(world, ["urlUpdate"]);
      hardLetter(world.mounted, "b", "KeyB");
      hardLetter(world.mounted, "c", "KeyC");
      tap(world.mounted, "Tab", "Tab");
      type(world.mounted, "d");
      runSteps(world, ["urlUpdate"]);
      type(world.mounted, "e");
      runSteps(world, ["answer"]);
      settle(world);
      expect(pageFrames(wireOf(world))).toEqual([
        "key rawKeyDown KeyB",
        "key char KeyB",
        "textRead field-1",
        "key keyUp KeyB",
        "textEdit field-1",
        "key rawKeyDown Tab",
        "textRead field-1",
        "key keyUp Tab",
        "text de",
      ]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    },
  );
});

describe("input that can move focus ends a lost press", () => {
  /** After a lost press: a Tab goes with its probe, and the letter after it reaches the page. */
  function expectTabThenLetterGo(
    world: ScheduleWorld,
    type: (mounted: MountedController, letter: string) => void,
  ): void {
    const before = wireOf(world).length;
    tap(world.mounted, "Tab", "Tab");
    type(world.mounted, "e");
    settle(world);
    const after = wireOf(world).slice(before);
    expect(pageFrames(after.slice(0, 3))).toEqual([
      "key rawKeyDown Tab",
      "textRead field-1",
      "key keyUp Tab",
    ]);
    expect(reachesWire(after, "e")).toBe(true);
  }

  function lostTap(world: ScheduleWorld): void {
    const touch = {
      pointerId: 2,
      pointerType: "touch",
      isPrimary: true,
      ...TAP,
      button: 0,
    } as const;
    world.mounted.controller.setInputAccess("navigation");
    fireEvent.pointerDown(world.mounted.overlay, { ...touch, buttons: 1 });
    fireEvent.pointerUp(world.mounted.overlay, { ...touch, buttons: 0 });
    world.mounted.controller.setInputAccess("all");
  }

  const HELD_TAB_LOSSES: ReadonlyArray<{
    readonly edge: string;
    readonly lose: (world: ScheduleWorld) => void;
  }> = [
    {
      edge: "a load",
      lose: ({ mounted }) => {
        mounted.controller.noteNavState("https://example.test/next", true);
      },
    },
    { edge: "an arm loss", lose: SCHEDULE_ACTIONS.reconnect },
  ];

  it.each(KEYBOARDS)(
    "a tap lost during a hold, then a Tab, then a $how e: the Tab goes with its probe, e reaches the page, and nothing more is told",
    ({ type }) => {
      const world = newWorld(PRESS_KINDS[0], "honoured");
      lostTap(world);
      expectTabThenLetterGo(world, type);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
    },
  );

  describe.each(HELD_TAB_LOSSES)("a held Tab dropped at $edge", ({ lose }) => {
    it.each(KEYBOARDS)(
      "then a Tab after the grant, then a $how e: the Tab goes with its probe, e reaches the page, and nothing is told",
      ({ type }) => {
        const world = newWorld(PRESS_KINDS[0], "honoured");
        runSteps(world, ["urlUpdate", "reconnect", "nontext"]);
        lose(world);
        runSteps(world, ["grant", "sampleA"]);
        expectTabThenLetterGo(world, type);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );
  });

  describe("a navigation command", () => {
    const reloadChord: WorldStep = ({ mounted }) => {
      mounted.controller.handleTileKeyDown(
        new KeyboardEvent("keydown", {
          key: "r",
          code: "KeyR",
          metaKey: true,
          ctrlKey: true,
          bubbles: true,
        }),
      );
    };

    it("held for the grant and dropped at an arm reset is a lost press: a letter after it is refused and told once", () => {
      const world = newWorld(PRESS_KINDS[0], "honoured");
      runSteps(world, ["reconnect", reloadChord, "reconnect"]);
      softLetter(world.mounted, "k");
      runSteps(world, ["grant", "sampleA"]);
      const wire = wireOf(world);
      expect(wire.filter((frame) => frame.kind === "reload")).toEqual([]);
      expect(reachesWire(wire, "k")).toBe(false);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    });

    it("that reaches the page ends the loss: the letter after it goes, and nothing more is told", () => {
      const world = newWorld(PRESS_KINDS[0], "honoured");
      runSteps(world, ["reconnect", reloadChord, "reconnect"]);
      softLetter(world.mounted, "k");
      runSteps(world, ["grant", "sampleA", reloadChord]);
      softLetter(world.mounted, "n");
      settle(world);
      const wire = wireOf(world);
      expect(wire.filter((frame) => frame.kind === "reload")).toHaveLength(1);
      expect(reachesWire(wire, "n")).toBe(true);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    });
  });
});

describe("a pen during a hold on a phone that follows page focus", () => {
  function pen(
    mounted: MountedController,
    phase: "down" | "move" | "up",
    at: {
      readonly dx: number;
      readonly button: number;
      readonly pointerId: number;
    },
  ): void {
    const init = {
      pointerId: at.pointerId,
      pointerType: "pen",
      isPrimary: true,
      clientX: TAP.clientX + at.dx,
      clientY: TAP.clientY,
      button: at.button,
      buttons: phase === "up" ? 0 : 1 << at.button,
      detail: 1,
    };
    if (phase === "down") fireEvent.pointerDown(mounted.overlay, init);
    else if (phase === "move") fireEvent.pointerMove(mounted.overlay, init);
    else fireEvent.pointerUp(mounted.overlay, init);
  }

  function heldPen(play: (mounted: MountedController) => void): ScheduleWorld {
    const world = newWorld(PRESS_KINDS[2], "honoured");
    world.mounted.controller.setInputAccess("navigation");
    play(world.mounted);
    world.mounted.controller.setInputAccess("all");
    softLetter(world.mounted, "k");
    settle(world);
    return world;
  }

  it("that drags 150 px and lifts is no tap: k reaches the page and nothing is told", () => {
    const world = heldPen((mounted) => {
      pen(mounted, "down", { dx: 0, button: 0, pointerId: 3 });
      pen(mounted, "move", { dx: 150, button: 0, pointerId: 3 });
      pen(mounted, "up", { dx: 150, button: 0, pointerId: 3 });
    });
    expect(reachesWire(wireOf(world), "k")).toBe(true);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
  });

  it("control: a tap in place is a lost press, and k is told once", () => {
    const world = heldPen((mounted) => {
      pen(mounted, "down", { dx: 0, button: 0, pointerId: 3 });
      pen(mounted, "up", { dx: 0, button: 0, pointerId: 3 });
    });
    expect(reachesWire(wireOf(world), "k")).toBe(false);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
  });

  it("control: the secondary button is still lost at the down, even when it drags", () => {
    const world = heldPen((mounted) => {
      pen(mounted, "down", { dx: 0, button: 2, pointerId: 3 });
      pen(mounted, "move", { dx: 150, button: 2, pointerId: 3 });
      pen(mounted, "up", { dx: 150, button: 2, pointerId: 3 });
    });
    expect(reachesWire(wireOf(world), "k")).toBe(false);
    expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
  });

  it("whose lift never arrives does not swallow a new pen tap: the tap reaches the page as a press and k after it goes", () => {
    const world = newWorld(PRESS_KINDS[2], "honoured");
    const { mounted } = world;
    mounted.controller.setInputAccess("navigation");
    pen(mounted, "down", { dx: 0, button: 0, pointerId: 3 });
    pen(mounted, "move", { dx: 150, button: 0, pointerId: 3 });
    mounted.controller.setInputAccess("all");
    pen(mounted, "down", { dx: 300, button: 0, pointerId: 4 });
    pen(mounted, "up", { dx: 300, button: 0, pointerId: 4 });
    softLetter(mounted, "k");
    settle(world);
    const marks = pageFrames(wireOf(world));
    expect(marks.slice(0, 2)).toEqual(["pointer down", "pointer up"]);
    expect(marks).toContain("text k");
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });
});

describe("held keys stay across a URL changed in place", () => {
  describe.each([
    { when: "after each letter", afterEach: true },
    { when: "once before the answer", afterEach: false },
  ])("a search field with the URL updated $when", ({ afterEach: each }) => {
    it.each(KEYBOARDS)(
      "cats typed with a $how keyboard and then Enter: every letter reaches the field in order, then Enter, and nothing is told",
      ({ type }) => {
        const world = newWorld(PRESS_KINDS[0], "honoured");
        runSteps(world, ["urlUpdate"]);
        for (const letter of "cats") {
          type(world.mounted, letter);
          if (each) runSteps(world, ["urlUpdate"]);
        }
        if (!each) runSteps(world, ["urlUpdate"]);
        tap(world.mounted, "Enter", "Enter");
        runSteps(world, ["answer"]);
        settle(world);
        const wire = wireOf(world);
        const typed = wire.flatMap((frame) => {
          if (frame.kind === "textEdit") return [frame.text];
          return frame.kind === "keyboard" && frame.type === "char"
            ? [frame.code.slice(3).toLowerCase()]
            : [];
        });
        expect(typed).toEqual([..."cats"]);
        expect(pageFrames(wire.slice(-2))).toEqual([
          "key rawKeyDown Enter",
          "key keyUp Enter",
        ]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );
  });

  it.each(KEYBOARDS)(
    "a native touch held behind y's read is dropped at the update: a $how m and an Enter behind it are refused, m told once and no Enter reaches the page",
    ({ type }) => {
      const world = newWorld(PRESS_KINDS[1], "honoured");
      runSteps(world, ["urlUpdate", "letterX"]);
      hardLetter(world.mounted, "y", "KeyY");
      runSteps(world, ["pressB"]);
      type(world.mounted, "m");
      tap(world.mounted, "Enter", "Enter");
      runSteps(world, ["urlUpdate", "answer"]);
      settle(world);
      const wire = wireOf(world);
      expect(reachesWire(wire, "m")).toBe(false);
      expect(
        wire.filter(
          (frame) => frame.kind === "keyboard" && frame.code === "Enter",
        ),
      ).toEqual([]);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    },
  );

  describe.each(["ArrowLeft", "Escape"])("a held %s", (key) => {
    it.each([PRESS_KINDS[0], PRESS_KINDS[2]])(
      "behind a held tap ($name) goes in its order after the tap and its probe",
      (kind) => {
        const world = newWorld(kind, "honoured");
        runSteps(world, ["urlUpdate", "letterX"]);
        hardLetter(world.mounted, "y", "KeyY");
        runSteps(world, ["pressB"]);
        tap(world.mounted, key, key);
        runSteps(world, ["urlUpdate", "answer"]);
        settle(world);
        expect(pageFrames(wireOf(world)).slice(-4)).toEqual([
          "pointer up",
          "textRead field-1",
          `key rawKeyDown ${key}`,
          `key keyUp ${key}`,
        ]);
        expect(timesTold(world.mounted.fieldConflicts)).toBe(0);
      },
    );
  });
});

describe("what only the gap leaves at a same-document URL update", () => {
  /** A desktop tile with no arm: what is typed waits for the grant, and the page's URL is known. */
  function unarmedAtFirstUrl(): MountedController {
    coarsePointer();
    const mounted = unarmedDesktop();
    mounted.controller.noteNavState("https://first.test/", false);
    return mounted;
  }

  function updateThenGrant(mounted: MountedController): void {
    mounted.controller.noteNavState("https://second.test/", false);
    mounted.controller.noteArmed(1);
  }

  function holdsFrame(
    mounted: MountedController,
    matches: (frame: BrowserScreencastClientFrame) => boolean,
  ): boolean {
    return mounted.sent.some(matches);
  }

  const isKey =
    (code: string, type: string) =>
    (frame: BrowserScreencastClientFrame): boolean =>
      frame.kind === "keyboard" && frame.code === code && frame.type === type;

  it.each(KEYBOARDS)(
    "a Tab behind a native touch the update drops leaves with it as a lost press: no Tab reaches the page, and a $how k after the grant is refused and told once",
    ({ type }) => {
      const world = newWorld(PRESS_KINDS[1], "honoured");
      runSteps(world, [
        "urlUpdate",
        "reconnect",
        "urlUpdate",
        "pressB",
        "nontext",
        "urlUpdate",
        "grant",
        "sampleA",
      ]);
      type(world.mounted, "k");
      settle(world);
      const wire = wireOf(world);
      expect(
        wire.filter(
          (frame) => frame.kind === "keyboard" && frame.code === "Tab",
        ),
      ).toEqual([]);
      expect(reachesWire(wire, "k")).toBe(false);
      expect(timesTold(world.mounted.fieldConflicts)).toBe(1);
    },
  );

  it("an arrow behind typing the update retires leaves with it: no x and no ArrowLeft reach the page, and the loss is told once", () => {
    const mounted = unarmedAtFirstUrl();
    typeIme(mounted, "x", "x");
    tap(mounted, "ArrowLeft", "ArrowLeft");
    updateThenGrant(mounted);
    expect(reachesWire(mounted.sent, "x")).toBe(false);
    expect(holdsFrame(mounted, isKey("ArrowLeft", "rawKeyDown"))).toBe(false);
    expect(holdsFrame(mounted, isKey("ArrowLeft", "keyUp"))).toBe(false);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("a tap behind typing the update retires leaves with it as a lost press: no pointer frame and no x reach the page, and a k after the grant is refused and told once", () => {
    const mounted = unarmedAtFirstUrl();
    typeIme(mounted, "x", "x");
    PRESS_KINDS[0].press(mounted, TAP);
    updateThenGrant(mounted);
    typeIme(mounted, "k", "k");
    expect(mounted.sent.filter((frame) => frame.kind === "pointer")).toEqual([
      expect.objectContaining({ type: "wheel" }),
    ]);
    expect(reachesWire(mounted.sent, "x")).toBe(false);
    expect(reachesWire(mounted.sent, "k")).toBe(false);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });

  it("an arrow's release owed behind typing that leaves is not left behind: the keydown and the keyUp both reach the page and x does not", () => {
    const mounted = unarmedAtFirstUrl();
    press(mounted, "ArrowLeft", "ArrowLeft", true);
    typeIme(mounted, "x", "x");
    press(mounted, "ArrowLeft", "ArrowLeft", false);
    updateThenGrant(mounted);
    expect(holdsFrame(mounted, isKey("ArrowLeft", "rawKeyDown"))).toBe(true);
    expect(holdsFrame(mounted, isKey("ArrowLeft", "keyUp"))).toBe(true);
    expect(reachesWire(mounted.sent, "x")).toBe(false);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });
});

describe("a toolbar Back held across a same-document URL update", () => {
  const goBacks = (mounted: MountedController): number =>
    mounted.sent.filter((frame) => frame.kind === "goBack").length;

  it("behind a native tap the update drops goes once and ends the loss: a k after the re-arm reaches the page", () => {
    const mounted = nativeTouchPhone();
    mounted.controller.setVisible(true);
    mounted.controller.noteNavState("https://example.test/?q=a", false);
    mounted.controller.noteArmDisplaced();
    nativeTap(mounted, { clientX: 600, clientY: 300 });
    mounted.controller.requestNav({ kind: "goBack" });
    mounted.controller.noteNavState("https://example.test/?q=moved", false);
    mounted.controller.noteArmed(2);
    mounted.controller.noteTextFieldReady(true);
    mounted.controller.noteTextField(
      field({ text: "a", selectionStart: 1, selectionEnd: 1, sampleSeq: 50 }),
    );
    softLetter(mounted, "k");
    expect(goBacks(mounted)).toBe(1);
    expect(pageFrames(mounted.sent).at(-1)).toBe("textEdit field-1");
    expect(timesTold(mounted.fieldConflicts)).toBe(0);
  });

  it("behind typing the update retires goes once, and only the typing is told", () => {
    coarsePointer();
    const mounted = unarmedDesktop();
    mounted.controller.noteNavState("https://example.test/?q=a", false);
    typeIme(mounted, "m", "m");
    mounted.controller.requestNav({ kind: "goBack" });
    mounted.controller.noteNavState("https://example.test/?q=moved", false);
    mounted.controller.noteArmed(1);
    expect(goBacks(mounted)).toBe(1);
    expect(reachesWire(mounted.sent, "m")).toBe(false);
    expect(timesTold(mounted.fieldConflicts)).toBe(1);
  });
});

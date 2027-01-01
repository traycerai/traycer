import { expect, test, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

/**
 * A kept thread that changed while it was hidden is right in the FIRST frame
 * it is painted in (`src/__tests__/browser/kept-thread-switch.tsx`, whose
 * probe `kept-thread-switch.spec.ts` declares). That spec asks where the
 * thread comes to rest; this one asks what a person sees first. Every case
 * runs as the desktop app and as the installed phone app.
 */

type ThreadName = "short" | "long";

/**
 * What arrives while the thread is hidden, and the least height it then has.
 * A `pair` is two sizes that depend on each other: a picture and a box that
 * takes the picture's height, which needs two frames of layout.
 */
const LATE_CONTENT = [
  { kind: "picture", name: "a picture", tall: 240 },
  { kind: "comparison", name: "a code comparison", tall: 200 },
  {
    kind: "pair",
    name: "a pair of sizes, one following the other,",
    tall: 480,
  },
] as const;

type LateContent = (typeof LATE_CONTENT)[number]["kind"];

/** What one painted frame showed of the long thread. */
interface PaintedFrame {
  /** The transcript was on screen: selected, not held, not transparent. */
  readonly shown: boolean;
  readonly fromEnd: number;
  readonly lastRowUp: number | null;
  readonly mode: string | null;
  /** The watched row's top below the transcript's top; null when unmounted. */
  readonly rowTop: number | null;
  readonly clientHeight: number;
  readonly hasMarker: boolean;
  /** The colour and the size, in px, of an answer's text. */
  readonly textColor: string;
  readonly textSize: number;
  /** What the elements that fade show (`putFades`); null while there are none. */
  readonly fades: Fades | null;
}

interface Fades {
  /** The text colour of an element whose colour change fades. */
  readonly color: string;
  /** The opacity of an element that fades in when it arrives. */
  readonly arrived: number;
  /** The height of a part that opens over time. */
  readonly opened: number;
}

declare global {
  interface Window {
    __returnFrames: {
      readonly frames: PaintedFrame[];
      running: boolean;
    };
    /** One line in the transcript, and one in a shadow root there. */
    __evenFades: HTMLElement[] | undefined;
    /** Each end the page told of a fade: the line's place in `__evenFades`, and when. */
    __fadeEnds: Array<{ readonly line: number; readonly at: number }>;
    __keyboardFrames: Promise<readonly KeyboardFrame[]>;
  }
}

const STRICT_BOTTOM_PX = 1;
const HELD_PX = 2;
const LONG_STEPS = 40;
/** Frames after the first painted one that must still show the same thing. */
const WATCHED_FRAMES = 20;
const FADE_MS = 300;
const OPENED_PX = 120;
const EVEN_FADE_MS = 3000;
/** The longest a fade may take to begin after its change. */
const LATE_MS = 150;
/** A text size a person can choose that is not the app's own. */
const CHOSEN_TEXT_SIZE = 19;
const RESIZED_BY = { width: 60, height: 160 } as const;
/** An answer's text in the long thread. */
const ANSWER_TEXT = '[data-thread="long"] .prose p';

const DEVICES = [
  { device: "desktop", query: "", size: { width: 1280, height: 800 } },
  { device: "phone", query: "&phone", size: { width: 412, height: 860 } },
] as const;

type Device = (typeof DEVICES)[number];

async function show(page: Page, name: ThreadName): Promise<void> {
  await switched(page, async () => {
    const { x, y } = await centreOf(page.getByTestId(`strip-${name}`));
    await page.mouse.click(x, y);
  });
}

/**
 * Switches with no pointer. Once a pointer has been on the page the browser
 * lays the page out before the next frame to find what is under it, which puts
 * right what the first frame would show by itself.
 */
async function showByKey(page: Page, name: ThreadName): Promise<void> {
  await switched(page, async () => {
    await page.getByTestId(`strip-${name}`).focus();
    await page.keyboard.press("Enter");
  });
}

async function switched(page: Page, press: () => Promise<void>): Promise<void> {
  const before = await page.evaluate(() =>
    window.__switchProbe.paintedSwitches(),
  );
  await press();
  await page.waitForFunction(
    (count) => window.__switchProbe.paintedSwitches() > count,
    before,
    { polling: "raf" },
  );
}

/** Loads the page, mounts both threads, and leaves the long one shown and at rest. */
async function open(page: Page, device: Device, query: string): Promise<void> {
  await openBy(show, page, device, query);
}

async function openBy(
  showThread: typeof show,
  page: Page,
  device: Device,
  query: string,
): Promise<void> {
  await page.setViewportSize(device.size);
  await page.goto(
    `${fixture("kept-thread-switch")}?steps=${String(LONG_STEPS)}${device.query}${query}`,
  );
  await page.waitForFunction(() => window.__switchProbe.ready());
  if ((await page.evaluate(() => window.__switchProbe.shown())) !== "long")
    await showThread(page, "long");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__switchProbe.hasText("long", "LONG-END-MARKER"),
      ),
    )
    .toBe(true);
  await nextFrames(page, WATCHED_FRAMES);
}

/** The text colour these classes have now, read outside every chat. */
async function themeColor(page: Page, className: string): Promise<string> {
  return page.evaluate((name) => {
    const sample = document.createElement("span");
    sample.className = name;
    document.body.append(sample);
    const { color } = getComputedStyle(sample);
    sample.remove();
    return color;
  }, className);
}

interface Reading {
  readonly rowKey: string;
  readonly offset: number;
}

/** The reader wheels into the middle of the long thread and rests on a row. */
async function readInTheMiddle(page: Page): Promise<Reading> {
  const { x, y } = await centreOf(
    page.getByTestId("chat-messages-scroll").last(),
  );
  await page.mouse.move(x, y);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -1500 }], 0);
  await nextFrames(page, WATCHED_FRAMES);
  const view = await page.evaluate(() => window.__switchProbe.view());
  if (view?.reading === null || view?.reading === undefined)
    throw new Error("no row is read");
  expect(view.mode).toBe("free-scrolling");
  return view.reading;
}

/**
 * Switches to the long thread and returns what its painted frames showed, from
 * the first one on. A frame is read in a task posted from its animation frame:
 * that runs after the frame was painted, with the layout it was painted from.
 */
async function framesOfReturn(
  page: Page,
  watched: { readonly rowKey: string; readonly marker: string },
): Promise<readonly PaintedFrame[]> {
  await page.evaluate(
    ({ rowKey, marker, answerText }) => {
      window.__returnFrames = { frames: [], running: true };
      const readFades = (): Fades | null => {
        const part = (name: string): HTMLElement | null =>
          document.querySelector(`[data-testid="fade-${name}"]`);
        const colour = part("colour");
        const arrived = part("arrived");
        const opened = part("opened");
        if (colour === null || arrived === null || opened === null) return null;
        return {
          color: getComputedStyle(colour).color,
          arrived: Number(getComputedStyle(arrived).opacity),
          opened: opened.offsetHeight,
        };
      };
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        const probe = window.__switchProbe;
        const paint = probe.paint("long");
        const view = probe.shown() === "long" ? probe.view() : null;
        const text = document.querySelector(answerText);
        window.__returnFrames.frames.push({
          shown:
            view !== null &&
            paint !== null &&
            paint.opacity === 1 &&
            !paint.held,
          fromEnd: view === null ? -1 : view.fromEnd,
          lastRowUp: view === null ? null : view.lastRowUp,
          mode: view === null ? null : view.mode,
          rowTop: view === null ? null : probe.rowTop(rowKey),
          clientHeight: view === null ? 0 : view.clientHeight,
          hasMarker: probe.hasText("long", marker),
          textColor: text === null ? "" : getComputedStyle(text).color,
          textSize:
            text === null
              ? 0
              : Number.parseFloat(getComputedStyle(text).fontSize),
          fades: readFades(),
        });
      };
      const tick = (): void => {
        channel.port2.postMessage(null);
        if (window.__returnFrames.running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    { ...watched, answerText: ANSWER_TEXT },
  );
  await show(page, "long");
  await page.waitForFunction(
    (count) =>
      window.__returnFrames.frames.filter((frame) => frame.shown).length >
      count,
    WATCHED_FRAMES,
    { polling: "raf" },
  );
  const frames = await page.evaluate(() => {
    window.__returnFrames.running = false;
    return window.__returnFrames.frames;
  });
  return frames.filter((frame) => frame.shown);
}

function expectAtTheEnd(frames: readonly PaintedFrame[]): void {
  const wrong = frames.filter(
    (frame) =>
      frame.mode !== "following-end" || frame.fromEnd > STRICT_BOTTOM_PX,
  );
  expect(wrong, "every painted frame is at the end").toEqual([]);
}

/**
 * For a change of text size, by the last row: the list can hold empty space
 * under it for a frame while it takes in the rows' new heights, which adds to
 * `fromEnd` and which no one sees.
 */
function expectLastRowAtRest(
  frames: ReadonlyArray<{
    readonly fromEnd: number;
    readonly lastRowUp: number | null;
  }>,
): void {
  const rest = frames[frames.length - 1];
  expect(rest.fromEnd).toBeLessThanOrEqual(STRICT_BOTTOM_PX);
  expect(
    frames.filter(
      ({ lastRowUp }) =>
        lastRowUp === null ||
        rest.lastRowUp === null ||
        Math.abs(lastRowUp - rest.lastRowUp) > STRICT_BOTTOM_PX,
    ),
    `every painted frame has the last row ${String(rest.lastRowUp)}px up`,
  ).toEqual([]);
}

function expectReadingHeld(
  frames: readonly PaintedFrame[],
  reading: Reading,
): void {
  const wrong = frames.filter(
    (frame) =>
      frame.rowTop === null ||
      Math.abs(frame.rowTop - reading.offset) > HELD_PX,
  );
  expect(
    wrong,
    `every painted frame has ${reading.rowKey} ${reading.offset.toFixed(1)}px down`,
  ).toEqual([]);
}

/** When, on the browser's own animation clock, the fades began and turned back. */
interface EvenFade {
  readonly begun: number;
  readonly turned: number | null;
}

/** What one painted frame showed, read inside the frame (`framesByKeyboard`). */
interface KeyboardFrame {
  /** The browser's own animation clock in this frame. */
  readonly at: number;
  readonly fromEnd: number;
  readonly lastRowUp: number | null;
  /** Of the two lines that fade (`putEvenFades`), or none. */
  readonly opacities: readonly number[];
}

const EVEN_FADES: ReadonlyArray<{
  readonly when: string;
  readonly ms: number;
  readonly run: (page: Page) => Promise<EvenFade>;
}> = [
  {
    when: "begun while hidden",
    ms: EVEN_FADE_MS,
    run: async (page) => {
      await showByKey(page, "short");
      const begun = await fadeEvenlyTo(page, 0);
      await animationClockReaches(page, begun + EVEN_FADE_MS / 4);
      return { begun, turned: null };
    },
  },
  {
    when: "turned back while hidden",
    ms: EVEN_FADE_MS,
    run: async (page) => {
      await showByKey(page, "short");
      const begun = await fadeEvenlyTo(page, 0);
      await animationClockReaches(page, begun + EVEN_FADE_MS / 4);
      const turned = await fadeEvenlyTo(page, 1);
      await animationClockReaches(page, turned + EVEN_FADE_MS / 10);
      return { begun, turned };
    },
  },
  {
    when: "begun just before the chat was left",
    ms: EVEN_FADE_MS,
    run: async (page) => {
      const begun = await fadeEvenlyTo(page, 0);
      await showByKey(page, "short");
      await animationClockReaches(page, begun + EVEN_FADE_MS / 4);
      return { begun, turned: null };
    },
  },
  {
    when: "begun and over while hidden",
    ms: FADE_MS,
    run: async (page) => {
      await showByKey(page, "short");
      const begun = await fadeEvenlyTo(page, 0);
      await animationClockReaches(page, begun + FADE_MS + LATE_MS);
      return { begun, turned: null };
    },
  },
  {
    when: "begun just before the chat was left and over while hidden",
    ms: FADE_MS,
    run: async (page) => {
      const begun = await fadeEvenlyTo(page, 0);
      await showByKey(page, "short");
      await animationClockReaches(page, begun + FADE_MS + LATE_MS);
      return { begun, turned: null };
    },
  },
];

for (const device of DEVICES) {
  test.describe(device.device, () => {
    for (const [place, query] of [
      ["another task", ""],
      ["the same pane", "&samePane"],
    ] as const) {
      test(`resized while a chat of ${place} was shown: a follower comes back at the end`, async ({
        page,
      }) => {
        await open(page, device, query);
        const before = await page.evaluate(
          () => window.__switchProbe.view()?.clientHeight ?? 0,
        );
        await show(page, "short");
        await page.setViewportSize({
          width: device.size.width - RESIZED_BY.width,
          height: device.size.height - RESIZED_BY.height,
        });
        await nextFrames(page, 3);
        const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
        expectAtTheEnd(frames);
        const resized = before - RESIZED_BY.height;
        expect(
          frames.filter((frame) => frame.clientHeight !== resized),
          `every painted frame is ${String(resized)}px tall`,
        ).toEqual([]);
      });
    }

    // The first showing of a task mounts it while the long thread is on its way
    // out (`?opensShort=left`), and measures every place on the canvas again.
    test("left by the first showing of another task: the row they read has not moved", async ({
      page,
    }) => {
      await open(page, device, "&opensShort=left");
      const reading = await readInTheMiddle(page);
      await show(page, "short");
      await nextFrames(page, 3);
      expectReadingHeld(
        await framesOfReturn(page, { rowKey: reading.rowKey, marker: "" }),
        reading,
      );
    });

    for (const { kind, name, tall } of LATE_CONTENT) {
      test(`${name} that arrives while hidden: a follower comes back at the end`, async ({
        page,
      }) => {
        await open(page, device, "");
        await lateContentWhileHidden(page, kind, null);
        expectAtTheEnd(await framesOfReturn(page, { rowKey: "", marker: "" }));
        await expectLateContentTall(page, tall);
      });

      test(`${name} that arrives above the reader while hidden: the row they read has not moved`, async ({
        page,
      }) => {
        await open(page, device, "");
        const reading = await readInTheMiddle(page);
        await lateContentWhileHidden(page, kind, reading.rowKey);
        expectReadingHeld(
          await framesOfReturn(page, { rowKey: reading.rowKey, marker: "" }),
          reading,
        );
        await expectLateContentTall(page, tall);
      });
    }

    test("a reply that ended while hidden is there, at the end", async ({
      page,
    }) => {
      await open(page, device, "");
      await page.evaluate(() => window.__switchProbe.setTurn("long", true));
      await show(page, "short");
      await page.evaluate(() => {
        window.__switchProbe.appendTurn("long", "ENDED-WHILE-HIDDEN", 6);
        window.__switchProbe.setTurn("long", false);
      });
      await nextFrames(page, 3);
      const frames = await framesOfReturn(page, {
        rowKey: "",
        marker: "ENDED-WHILE-HIDDEN",
      });
      expect(
        frames.filter((frame) => !frame.hasMarker),
        "every painted frame is current",
      ).toEqual([]);
      expectAtTheEnd(frames);
    });

    test("a text size and a theme chosen while hidden are there from the first frame", async ({
      page,
    }) => {
      await open(page, device, "");
      const before = await page.evaluate((answerText) => {
        const text = document.querySelector(answerText);
        const answer = text?.closest(".prose") ?? null;
        if (text === null || answer === null)
          throw new Error("the thread has no answer");
        const { color, fontSize } = getComputedStyle(text);
        return {
          color,
          classes: answer.className,
          size: Number.parseFloat(fontSize),
          appSize: Number.parseFloat(
            getComputedStyle(document.documentElement).fontSize,
          ),
        };
      }, ANSWER_TEXT);
      expect(before.color, "an answer has the theme's colour").toBe(
        await themeColor(page, before.classes),
      );
      await show(page, "short");
      await chooseLook(page, "dark", CHOSEN_TEXT_SIZE);
      const color = await themeColor(page, before.classes);
      expect(color, "the theme changed").not.toBe(before.color);
      const size = (before.size * CHOSEN_TEXT_SIZE) / before.appSize;
      const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
      expect(frames.filter(({ mode }) => mode !== "following-end")).toEqual([]);
      expectLastRowAtRest(frames);
      expect(
        frames.filter(
          (frame) =>
            frame.textColor !== color || Math.abs(frame.textSize - size) > 0.01,
        ),
        `every painted frame has ${color} at ${size.toFixed(2)}px`,
      ).toEqual([]);
    });

    test("fades that ran out while hidden are over in the first frame", async ({
      page,
    }) => {
      await open(page, device, "");
      await putFades(page);
      await show(page, "short");
      await startFades(page);
      await fadeTimeIsOver(page);
      const ended: Fades = {
        color: await themeColor(page, "text-destructive"),
        arrived: 1,
        opened: OPENED_PX,
      };
      const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
      expect(
        frames.filter(
          ({ fades }) =>
            fades === null ||
            fades.color !== ended.color ||
            fades.arrived !== ended.arrived ||
            fades.opened !== ended.opened,
        ),
        `every painted frame shows the end of the fades, ${JSON.stringify(ended)}`,
      ).toEqual([]);
      expectAtTheEnd(frames);
    });

    test("a larger text chosen while hidden: a follower comes back at the end by the keyboard", async ({
      page,
    }) => {
      await openBy(showByKey, page, device, "");
      await showByKey(page, "short");
      await chooseLook(page, "dark", CHOSEN_TEXT_SIZE);
      const frames = await framesByKeyboard(page);
      expectLastRowAtRest(frames);
    });

    for (const { when, ms, run } of EVEN_FADES) {
      test(`a fade that changes no size, ${when}, is in its place from the first frame`, async ({
        page,
      }) => {
        await openBy(showByKey, page, device, "");
        await putEvenFades(page, ms);
        const fade = await run(page);
        const frames = await framesByKeyboard(page);
        const wrong = frames.filter(
          ({ at, opacities }) =>
            opacities.length !== 2 ||
            opacities.some(
              (opacity) =>
                Math.abs(opacity - evenOpacity(fade, ms, at)) >
                (at - fade.begun > ms + LATE_MS ? 0 : LATE_MS / ms),
            ),
        );
        expect(wrong, JSON.stringify(fade)).toEqual([]);
      });
    }

    test("fades of every kind begun together while hidden are each in place from the first frame, and end once in their time", async ({
      page,
    }) => {
      await openBy(showByKey, page, device, "");
      await putMixedFades(page, EVEN_FADE_MS);
      await showByKey(page, "short");
      const begun = await fadeEvenlyTo(page, 0);
      await animationClockReaches(page, begun + (EVEN_FADE_MS * 3) / 4);
      const frames = await framesByKeyboard(page);
      const wrong = frames.filter(
        ({ at, opacities }) =>
          opacities.length !== MIXED_FADES.length ||
          opacities.some((opacity, line) => {
            const fade = {
              begun: begun + MIXED_FADES[line].delay,
              turned: null,
            };
            const due = evenOpacity(fade, EVEN_FADE_MS, at);
            return Math.abs(opacity - due) > LATE_MS / EVEN_FADE_MS;
          }),
      );
      expect(wrong, `begun at ${String(begun)}`).toEqual([]);
      const ends = await endsOfMixedFades(page);
      expect(
        ends.filter(
          ({ line, at }) => at < begun + MIXED_FADES[line].delay + EVEN_FADE_MS,
        ),
        `begun at ${String(begun)}`,
      ).toEqual([]);
    });

    test("fades that ended while hidden have each said so once when the chat is back", async ({
      page,
    }) => {
      await openBy(showByKey, page, device, "");
      await putMixedFades(page, FADE_MS);
      await showByKey(page, "short");
      const begun = await fadeEvenlyTo(page, 0);
      await animationClockReaches(page, begun + 2 * FADE_MS + LATE_MS);
      await showByKey(page, "long");
      await endsOfMixedFades(page);
    });

    // The panels at the message box and the picture's cover leave on it.
    test("an animation of the app's own that ends while hidden finishes there", async ({
      page,
    }) => {
      await openBy(showByKey, page, device, "");
      await showByKey(page, "short");
      const shownAtTheEnd = await page.evaluate(async (ms) => {
        const row = document.querySelector(
          '[data-thread="long"] [data-row-key]',
        );
        if (row === null) throw new Error("the thread has no row");
        const animation = row.animate([{ opacity: 0 }, { opacity: 1 }], ms);
        await new Promise((resolve) => {
          animation.onfinish = resolve;
        });
        return window.__switchProbe.shown();
      }, FADE_MS);
      expect(shownAtTheEnd).toBe("short");
    });
  });
}

function evenOpacity(
  { begun, turned }: EvenFade,
  ms: number,
  at: number,
): number {
  const down = Math.min(1, Math.max(0, (turned ?? at) - begun) / ms);
  const up = (at - (turned ?? at)) / ms;
  return Math.min(1, 1 - down + up);
}

/** Two lines in the last row whose opacity changes evenly, the second in a shadow root. */
async function putEvenFades(page: Page, ms: number): Promise<void> {
  await page.evaluate((duration) => {
    const row = window.__switchProbe.lastRow("long");
    const comparison = row.appendChild(document.createElement("div"));
    window.__evenFades = [row, comparison.attachShadow({ mode: "open" })].map(
      (place) => {
        const line = place.appendChild(document.createElement("p"));
        line.textContent = "even";
        line.style.cssText = `opacity:1;transition:opacity ${String(duration)}ms linear`;
        return line;
      },
    );
  }, ms);
  await nextFrames(page, 3);
}

/** Lines that fade as evenly, all begun by the same change of their opacity. */
const MIXED_FADES = [
  { kind: "transition", delay: 0, shadow: false },
  { kind: "transition", delay: 150, shadow: false },
  { kind: "keyframes", delay: 0, shadow: false },
  { kind: "transition", delay: 0, shadow: true },
] as const;

/** One line for each of `MIXED_FADES` in the last row, and a record of their ends. */
async function putMixedFades(page: Page, ms: number): Promise<void> {
  await page.evaluate(
    ({ fades, duration }) => {
      const row = window.__switchProbe.lastRow("long");
      const comparison = row.appendChild(document.createElement("div"));
      const drawn = comparison.attachShadow({ mode: "open" });
      const keyframes = row.appendChild(document.createElement("style"));
      keyframes.textContent = `
        @keyframes even { from { opacity: 1; } to { opacity: 0; } }
        .even[style*="opacity: 0"] { animation: even ${String(duration)}ms linear both; }
      `;
      window.__fadeEnds = [];
      window.__evenFades = fades.map(({ kind, delay, shadow }, index) => {
        const line = (shadow ? drawn : row).appendChild(
          document.createElement("p"),
        );
        line.textContent = "even";
        line.style.cssText = "opacity: 1;";
        if (kind === "keyframes") line.className = "even";
        else
          line.style.transition = `opacity ${String(duration)}ms linear ${String(delay)}ms`;
        for (const name of ["transitionend", "animationend"]) {
          line.addEventListener(name, () => {
            window.__fadeEnds.push({
              line: index,
              at: Number(document.timeline.currentTime),
            });
          });
        }
        return line;
      });
    },
    { fades: MIXED_FADES, duration: ms },
  );
  await nextFrames(page, 3);
}

/** Waits until the page has told of each line's end, and once only. */
async function endsOfMixedFades(
  page: Page,
): Promise<ReadonlyArray<{ readonly line: number; readonly at: number }>> {
  await page.waitForFunction(
    (count) => window.__fadeEnds.length >= count,
    MIXED_FADES.length,
    { polling: "raf" },
  );
  await nextFrames(page, WATCHED_FRAMES);
  const ends = await page.evaluate(() => window.__fadeEnds);
  expect(ends.map(({ line }) => line).sort()).toEqual(
    MIXED_FADES.map((_fade, line) => line),
  );
  return ends;
}

/** Changes every line in one frame, and returns the animation clock there. */
async function fadeEvenlyTo(page: Page, opacity: number): Promise<number> {
  return page.evaluate(async (to) => {
    await new Promise(requestAnimationFrame);
    for (const line of window.__evenFades ?? [])
      line.style.opacity = String(to);
    return Number(document.timeline.currentTime);
  }, opacity);
}

/**
 * Switches to the long thread by the keyboard and returns its first painted
 * frames. Nothing in the thread is asked before it is shown: the question alone
 * makes the browser style what it leaves alone while hidden.
 */
async function framesByKeyboard(page: Page): Promise<readonly KeyboardFrame[]> {
  await installFrameReader(page);
  await page.evaluate((count) => {
    window.__keyboardFrames = new Promise((resolve) => {
      const frames = new Map<number, KeyboardFrame>();
      const stop = window.__inEveryFrame((frame) => {
        const probe = window.__switchProbe;
        if (probe.shown() !== "long" || probe.paint("long")?.held !== false)
          return;
        if (frames.size === count && !frames.has(frame)) {
          stop();
          resolve([...frames.values()]);
          return;
        }
        const view = probe.view();
        frames.set(frame, {
          at: Number(document.timeline.currentTime),
          fromEnd: view?.fromEnd ?? Number.POSITIVE_INFINITY,
          lastRowUp: view?.lastRowUp ?? null,
          opacities: (window.__evenFades ?? []).map((line) =>
            Number(getComputedStyle(line).opacity),
          ),
        });
      });
    });
  }, WATCHED_FRAMES);
  await showByKey(page, "long");
  return page.evaluate(() => window.__keyboardFrames);
}

async function animationClockReaches(page: Page, time: number): Promise<void> {
  await page.waitForFunction(
    (until) => Number(document.timeline.currentTime) >= until,
    time,
    { polling: "raf" },
  );
}

/**
 * Chooses a look, and resolves when the thread has taken it on, hidden or not.
 * That takes time: the copy button of a code block grows to a new text size
 * over a transition, and the list follows its row a frame later. A box outside
 * every chat with the button's size and transition tells when it is over. The
 * hidden chat is not asked, since the question makes the browser style what it
 * may leave alone while hidden.
 */
async function chooseLook(
  page: Page,
  theme: "light" | "dark",
  textSize: number,
): Promise<void> {
  await page.evaluate(
    async ({ theme: chosen, textSize: size }) => {
      const box = document.createElement("div");
      box.className = "invisible fixed size-6 transition-all";
      document.body.append(box);
      // The transition needs a size to start from.
      box.getBoundingClientRect();
      const grown = new Promise((resolve) => {
        box.addEventListener("transitionend", resolve, { once: true });
      });
      window.__switchProbe.chooseLook(chosen, size);
      await grown;
      box.remove();
    },
    { theme, textSize },
  );
  await nextFrames(page, 3);
}

/**
 * Three elements in the last row that change over `FADE_MS`, with the app's own
 * classes: a colour, an entry animation, and a part that opens.
 */
async function putFades(page: Page): Promise<void> {
  await page.evaluate(
    ({ ms, height }) => {
      const row = window.__switchProbe.lastRow("long");
      const place = document.createElement("div");
      place.dataset.testid = "fades";
      place.innerHTML = `
        <p data-testid="fade-colour" class="text-foreground transition-colors" style="transition-duration:${String(ms)}ms">colour</p>
        <div data-testid="fade-opened" style="display:grid;grid-template-rows:0fr;transition:grid-template-rows ${String(ms)}ms">
          <div style="overflow:hidden;min-height:0"><div style="height:${String(height)}px"></div></div>
        </div>`;
      row.append(place);
    },
    { ms: FADE_MS, height: OPENED_PX },
  );
  await nextFrames(page, 3);
}

async function startFades(page: Page): Promise<void> {
  await page.evaluate((ms) => {
    const place = document.querySelector('[data-testid="fades"]');
    const colour = place?.querySelector('[data-testid="fade-colour"]') ?? null;
    const opened =
      place?.querySelector<HTMLElement>('[data-testid="fade-opened"]') ?? null;
    if (place === null || colour === null || opened === null)
      throw new Error("the fades are not there");
    colour.classList.replace("text-foreground", "text-destructive");
    opened.style.gridTemplateRows = "1fr";
    const arrived = document.createElement("p");
    arrived.dataset.testid = "fade-arrived";
    arrived.className = "animate-in fade-in";
    arrived.style.animationDuration = `${String(ms)}ms`;
    arrived.textContent = "arrived";
    place.append(arrived);
  }, FADE_MS);
}

/**
 * Resolves when a fade as long as theirs, outside every chat and started after
 * them, has ended: their time has run out by then, on the browser's own
 * animation clock. The hidden chat's own fades are not asked, since the
 * question makes the browser style what it may leave alone while hidden.
 */
async function fadeTimeIsOver(page: Page): Promise<void> {
  await nextFrames(page, 2);
  await page.evaluate(async (ms) => {
    const clock = document.createElement("div");
    document.body.append(clock);
    await clock.animate([{ opacity: 0 }, { opacity: 1 }], ms).finished;
    clock.remove();
  }, FADE_MS);
}

/**
 * Puts the content in a row above what the reader sees (`readingKey`), or in
 * the last row for a follower, hides the thread, and lets it arrive.
 */
async function lateContentWhileHidden(
  page: Page,
  kind: LateContent,
  readingKey: string | null,
): Promise<void> {
  await page.evaluate(
    ({ kind: content, readingKey: reading }) => {
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-thread="long"] [data-row-key]',
        ),
      ).sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      );
      const at =
        reading === null
          ? rows.length - 1
          : rows.findIndex((row) => row.dataset.rowKey === reading) - 1;
      const rowKey = rows.at(Math.max(at, 0))?.dataset.rowKey;
      if (rowKey === undefined || at < 0)
        throw new Error(`no row above ${String(reading)}`);
      window.__switchProbe.putLateContent("long", rowKey, content);
    },
    { kind, readingKey },
  );
  await nextFrames(page, 3);
  await show(page, "short");
  await page.evaluate(() => window.__switchProbe.deliverLateContent());
  // Asks whether it is there, never how tall it is: reading a size would lay
  // the hidden thread out, which is what must not be needed.
  await page.waitForFunction(() => {
    const place = document.querySelector('[data-testid="late-content"]');
    const picture = place?.querySelector("img") ?? null;
    if (picture !== null) return picture.complete && picture.naturalHeight > 0;
    return Array.from(place?.querySelectorAll("*") ?? []).some(
      (element) => element.shadowRoot?.textContent.includes("after11") ?? false,
    );
  });
  await nextFrames(page, 3);
}

/** The content did arrive, and moved something: it is as tall as it should be. */
async function expectLateContentTall(page: Page, tall: number): Promise<void> {
  const height = await page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-testid="late-content"]')
        ?.offsetHeight ?? 0,
  );
  expect(height).toBeGreaterThanOrEqual(tall);
}

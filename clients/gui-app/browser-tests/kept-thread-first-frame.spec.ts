import { expect, test, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";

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
  readonly mode: string | null;
  /** The watched row's top below the transcript's top; null when unmounted. */
  readonly rowTop: number | null;
  readonly clientHeight: number;
  readonly hasMarker: boolean;
  readonly color: string;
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
  /** The opacity of an element in a shadow root, which fades for longest. */
  readonly shadowed: number;
}

declare global {
  interface Window {
    __returnFrames: {
      readonly frames: PaintedFrame[];
      running: boolean;
    };
  }
}

const STRICT_BOTTOM_PX = 1;
const HELD_PX = 2;
const LONG_STEPS = 40;
/** Frames after the first painted one that must still show the same thing. */
const WATCHED_FRAMES = 20;
const FADE_MS = 300;
/** That of the fade in a shadow root: the last one to end. */
const SHADOWED_FADE_MS = 450;
const OPENED_PX = 120;

const DEVICES = [
  { device: "desktop", query: "", size: { width: 1280, height: 800 } },
  { device: "phone", query: "&phone", size: { width: 412, height: 860 } },
] as const;

type Device = (typeof DEVICES)[number];

async function show(page: Page, name: ThreadName): Promise<void> {
  const before = await page.evaluate(() =>
    window.__switchProbe.paintedSwitches(),
  );
  const { x, y } = await centreOf(page.getByTestId(`strip-${name}`));
  await page.mouse.click(x, y);
  await page.waitForFunction(
    (count) => window.__switchProbe.paintedSwitches() > count,
    before,
    { polling: "raf" },
  );
}

/** Loads the page, mounts both threads, and leaves the long one shown and at rest. */
async function open(page: Page, device: Device, query: string): Promise<void> {
  await page.setViewportSize(device.size);
  await page.goto(
    `${fixture("kept-thread-switch")}?steps=${String(LONG_STEPS)}${device.query}${query}`,
  );
  await page.waitForFunction(() => window.__switchProbe.ready());
  await show(page, "long");
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__switchProbe.hasText("long", "LONG-END-MARKER"),
      ),
    )
    .toBe(true);
  await nextFrames(page, WATCHED_FRAMES);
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
  await page.evaluate(({ rowKey, marker }) => {
    window.__returnFrames = { frames: [], running: true };
    const readFades = (): Fades | null => {
      const part = (name: string): HTMLElement | null =>
        document.querySelector(`[data-testid="fade-${name}"]`);
      const colour = part("colour");
      const arrived = part("arrived");
      const opened = part("opened");
      const shadowed = part("shadowed")?.shadowRoot?.querySelector("p") ?? null;
      if (
        colour === null ||
        arrived === null ||
        opened === null ||
        shadowed === null
      )
        return null;
      return {
        color: getComputedStyle(colour).color,
        arrived: Number(getComputedStyle(arrived).opacity),
        opened: opened.offsetHeight,
        shadowed: Number(getComputedStyle(shadowed).opacity),
      };
    };
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      const probe = window.__switchProbe;
      const paint = probe.paint("long");
      const view = probe.shown() === "long" ? probe.view() : null;
      const text = document.querySelector('[data-thread="long"] p');
      window.__returnFrames.frames.push({
        shown:
          view !== null && paint !== null && paint.opacity === 1 && !paint.held,
        fromEnd: view === null ? -1 : view.fromEnd,
        mode: view === null ? null : view.mode,
        rowTop: view === null ? null : probe.rowTop(rowKey),
        clientHeight: view === null ? 0 : view.clientHeight,
        hasMarker: probe.hasText("long", marker),
        color: text === null ? "" : getComputedStyle(text).color,
        fades: readFades(),
      });
    };
    const tick = (): void => {
      channel.port2.postMessage(null);
      if (window.__returnFrames.running) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, watched);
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
        await show(page, "short");
        const { width, height } = device.size;
        await page.setViewportSize({ width: width - 60, height: height - 160 });
        await nextFrames(page, 3);
        const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
        expectAtTheEnd(frames);
        expect(frames[0].clientHeight).toBe(frames.at(-1)?.clientHeight);
      });
    }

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
      expect(frames[0].hasMarker, "the first painted frame is current").toBe(
        true,
      );
      expectAtTheEnd(frames);
    });

    test("a text size and a theme chosen while hidden are there from the first frame", async ({
      page,
    }) => {
      await open(page, device, "");
      await show(page, "short");
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "19px";
        document.documentElement.classList.toggle("dark");
      });
      await nextFrames(page, 3);
      const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
      expectAtTheEnd(frames);
      expect(new Set(frames.map((frame) => frame.color)).size).toBe(1);
    });

    test("fades that ran out while hidden are over in the first frame", async ({
      page,
    }) => {
      await open(page, device, "");
      await putFades(page);
      await show(page, "short");
      await startFades(page);
      // Twice as long as they run: a hidden chat's fades end while it is hidden.
      await page.waitForTimeout(FADE_MS * 2);
      const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
      const last = frames.at(-1)?.fades ?? null;
      expect(last).toMatchObject({ arrived: 1, opened: OPENED_PX });
      const late = frames.filter(
        (frame) => JSON.stringify(frame.fades) !== JSON.stringify(last),
      );
      expect(late, "every painted frame shows the end of the fades").toEqual(
        [],
      );
      expectAtTheEnd(frames);
    });

    // A part that opens moves the transcript in every frame, so the chat is laid
    // out until all fades are over. One that changes no size does not do that.
    for (const { when, opens, leave } of [
      {
        when: "fades that change no size and ran out while hidden",
        opens: false,
        leave: async (page: Page) => {
          await show(page, "short");
          await startFadesOf(page, false);
        },
      },
      ...[true, false].map((opens) => ({
        when: `fades that began just before the chat was left${opens ? "" : " and change no size"}`,
        opens,
        leave: async (page: Page) => {
          await startFadesOf(page, opens);
          await show(page, "short");
        },
      })),
    ]) {
      test(`${when} are over in the first frame`, async ({ page }) => {
        await open(page, device, "");
        await putFades(page);
        await leave(page);
        await page.waitForTimeout(SHADOWED_FADE_MS * 1.5);
        const frames = await framesOfReturn(page, { rowKey: "", marker: "" });
        const last = frames.at(-1)?.fades ?? null;
        expect(last).toMatchObject({
          arrived: 1,
          opened: opens ? OPENED_PX : 0,
          shadowed: 0.5,
        });
        const late = frames.filter(
          (frame) => JSON.stringify(frame.fades) !== JSON.stringify(last),
        );
        expect(late, "every painted frame shows the end of the fades").toEqual(
          [],
        );
        expectAtTheEnd(frames);
      });
    }
  });
}

/**
 * Elements in the last row that change over time: with the app's own classes a
 * colour, an entry animation and a part that opens, and one in a shadow root,
 * as a code comparison has.
 */
async function putFades(page: Page): Promise<void> {
  await page.evaluate(
    ({ ms, shadowedMs, height }) => {
      const row = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-thread="long"] [data-row-key]',
        ),
      )
        .sort(
          (a, b) =>
            a.getBoundingClientRect().top - b.getBoundingClientRect().top,
        )
        .at(-1);
      if (row === undefined) throw new Error("the thread has no row");
      const place = document.createElement("div");
      place.dataset.testid = "fades";
      place.innerHTML = `
        <p data-testid="fade-colour" class="text-foreground transition-colors" style="transition-duration:${String(ms)}ms">colour</p>
        <div data-testid="fade-opened" style="display:grid;grid-template-rows:0fr;transition:grid-template-rows ${String(ms)}ms">
          <div style="overflow:hidden;min-height:0"><div style="height:${String(height)}px"></div></div>
        </div>`;
      const shadowed = place.appendChild(document.createElement("div"));
      shadowed.dataset.testid = "fade-shadowed";
      shadowed.attachShadow({
        mode: "open",
      }).innerHTML = `<p style="transition:opacity ${String(shadowedMs)}ms">shadowed</p>`;
      row.append(place);
    },
    { ms: FADE_MS, shadowedMs: SHADOWED_FADE_MS, height: OPENED_PX },
  );
  await nextFrames(page, 3);
}

function startFades(page: Page): Promise<void> {
  return startFadesOf(page, true);
}

/** Starts the fades of `putFades`: all, or those that change no size. */
async function startFadesOf(page: Page, opens: boolean): Promise<void> {
  await page.evaluate(
    ({ ms, opens: withPart }) => {
      const place = document.querySelector('[data-testid="fades"]');
      const colour =
        place?.querySelector('[data-testid="fade-colour"]') ?? null;
      const opened =
        place?.querySelector<HTMLElement>('[data-testid="fade-opened"]') ??
        null;
      const shadowed =
        place
          ?.querySelector('[data-testid="fade-shadowed"]')
          ?.shadowRoot?.querySelector("p") ?? null;
      if (
        place === null ||
        colour === null ||
        opened === null ||
        shadowed === null
      )
        throw new Error("the fades are not there");
      colour.classList.replace("text-foreground", "text-destructive");
      if (withPart) opened.style.gridTemplateRows = "1fr";
      shadowed.style.opacity = "0.5";
      const arrived = document.createElement("p");
      arrived.dataset.testid = "fade-arrived";
      arrived.className = "animate-in fade-in";
      arrived.style.animationDuration = `${String(ms)}ms`;
      arrived.textContent = "arrived";
      place.append(arrived);
    },
    { ms: FADE_MS, opens },
  );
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

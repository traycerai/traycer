import { expect, test, type Page } from "@playwright/test";
import {
  openAtRest,
  pointAtTranscript,
  restHydrated,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { nextFrames } from "./support/fixtures";

/**
 * A long chat that other agents message every few seconds, read at its end in
 * the bots view. A message another agent sent, and a bot turn whose body is
 * held and that the view does not draw, leave no placeholder there. The host
 * answers a range 300 ms late, so every appended row is in the index before
 * its body.
 */

/** Appended rows reach the client through the index alone, bodies after. */
const QUERY = "&dock=none&turns=120&tailBytes=65536&appendSnapshot=none";
/** Appended rows ride the bounded snapshot, as the host republishes an append. */
const QUERY_LIVE = "&dock=none&turns=120&tailBytes=65536";
const RANGE_LATENCY_MS = 300;
const PERSON_TEXT = "Person writes: please continue";
const STEER_TEXT = "Person steers: use the other branch";

interface BurstStep {
  readonly atMs: number;
  readonly op:
    | "agent"
    | "answer"
    | "tool"
    | "bot-send"
    | "person"
    | "steer"
    | "steer-after-send"
    | "drop"
    | "reindex"
    | "turn-start"
    | "turn-end";
  readonly text: string;
}

/** Rows another agent sends and plain tool turns, which the bots view hides;
 *  sends to the person, which it shows; the person's own send; a message of
 *  theirs steered into a running bot turn; a stream drop that resumes 400 ms
 *  later. */
const BURST: readonly BurstStep[] = [
  { atMs: 200, op: "agent", text: "Agent message 1" },
  { atMs: 450, op: "tool", text: "" },
  { atMs: 700, op: "agent", text: "Agent message 2" },
  { atMs: 950, op: "bot-send", text: "Bot sends 1: found it" },
  { atMs: 1200, op: "tool", text: "" },
  { atMs: 1450, op: "agent", text: "Agent message 3" },
  { atMs: 1700, op: "agent", text: "Agent message 4" },
  { atMs: 1950, op: "tool", text: "" },
  { atMs: 2200, op: "bot-send", text: "Bot sends 2: the tests pass" },
  { atMs: 2450, op: "agent", text: "Agent message 5" },
  { atMs: 2700, op: "person", text: PERSON_TEXT },
  { atMs: 3000, op: "steer", text: STEER_TEXT },
  // A newer epoch: the host renumbers the chat and the client resnapshots.
  { atMs: 3400, op: "reindex", text: "" },
  { atMs: 3250, op: "tool", text: "" },
  { atMs: 3450, op: "agent", text: "Agent message 6" },
  { atMs: 3700, op: "drop", text: "400" },
  { atMs: 3900, op: "agent", text: "Agent message 7" },
  { atMs: 4300, op: "tool", text: "" },
  { atMs: 4550, op: "bot-send", text: "Bot sends 3: all done" },
  { atMs: 4800, op: "agent", text: "Agent message 8" },
  { atMs: 5050, op: "tool", text: "" },
  { atMs: 5300, op: "agent", text: "Agent message 9" },
];
/** What the end of the chat holds in each view: the bots view draws every
 *  row it shows there; the Detailed view's rows are taller, so only the last. */
function endTexts(view: "bots" | "detailed"): readonly string[] {
  return view === "bots" ? SHOWN_TEXTS : ["Agent message 9"];
}

const SHOWN_TEXTS = BURST.filter(
  (step) =>
    step.op === "bot-send" || step.op === "person" || step.op === "steer",
).map((step) => step.text);

interface Frame {
  readonly t: number;
  readonly watchedTop: number | null;
  readonly watchedText: string | null;
  readonly watchedVisible: boolean;
  readonly invalidated: boolean;
  readonly toolState: "absent" | "pending" | "loaded";
  /** Placeholder rows overlapping the viewport. */
  readonly placeholdersInView: number;
  /**
   * How many of those stand for a row the bots view is known not to draw: a
   * message another agent sent (its index entry says so), or a bot turn
   * whose body a span already holds.
   */
  readonly knownHiddenPlaceholders: number;
  /** The steered message's row is mounted as a placeholder. */
  readonly steerPlaceholder: boolean;
  /**
   * The state a steer passes through: a range for a sibling slice of its turn
   * has retired the person's live copy, and no span yet draws the person's
   * own row.
   */
  readonly steerSiblingOnly: boolean;
  /** A span now serves the person's own row. */
  readonly steerSpanned: boolean;
  /** The person's send, and the message steered into a turn, are in the list's text. */
  readonly personSeen: boolean;
  readonly steerSeen: boolean;
}

declare global {
  interface Window {
    __tailFrames?: { frames: Frame[]; stop: () => void };
    __burstProbe: {
      runBurst: (steps: readonly BurstStep[]) => Promise<void>;
      hiddenRows: () => {
        readonly agent: readonly string[];
        readonly tool: readonly string[];
      };
    };
  }
}

/** Samples the list every animation frame until `stop`. */
async function startSampling(
  page: Page,
  watchedId: string | null,
  reindexOnSibling: false | "shrink" | "same",
): Promise<void> {
  await page.evaluate(
    ({ personText, steerText, messageId, reindexOnSibling }) => {
      const frames: Frame[] = [];
      let running = true;
      let reindexed = false;
      let rememberedSteerOrdinal: number | null = null;
      const start = performance.now();
      const toolState = (
        ordinals: Set<number>,
        loaded: (ordinal: number) => boolean,
      ): Frame["toolState"] => {
        if (ordinals.size === 0) return "absent";
        return Array.from(ordinals).every(loaded) ? "loaded" : "pending";
      };
      const readWatched = (node: HTMLElement | null, view: DOMRect) => {
        const watched =
          messageId === null || node === null
            ? null
            : node.querySelector<HTMLElement>(
                `[data-row-key][data-message-id="${CSS.escape(messageId)}"]`,
              );
        if (watched === null)
          return { watchedVisible: false, watchedTop: null, watchedText: null };
        const box = watched.getBoundingClientRect();
        return {
          watchedVisible:
            box.bottom > view.top &&
            box.top < view.bottom &&
            watched.checkVisibility({ visibilityProperty: true }),
          watchedTop: box.top - view.top,
          watchedText: watched.textContent,
        };
      };
      const reindex = (siblingOnly: boolean): void => {
        if (!reindexOnSibling || !siblingOnly || reindexed) return;
        reindexed = true;
        const probe = window.__chatScrollProbe;
        probe.holdRanges();
        probe.holdResnapshots();
        if (reindexOnSibling === "shrink") probe.dropTurn(0);
        else probe.reindex();
      };
      const readViewport = (node: HTMLElement | null) => {
        const view = node?.getBoundingClientRect() ?? new DOMRect();
        const placeholders = Array.from(
          node?.querySelectorAll<HTMLElement>(
            '[data-testid="chat-transcript-placeholder-row"]',
          ) ?? [],
        ).filter((element) => {
          const box = element.getBoundingClientRect();
          return box.bottom > view.top && box.top < view.bottom;
        });
        return { view, placeholders, text: node?.textContent ?? "" };
      };
      const sample = (): void => {
        const node = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        // A missing scroll subtree is itself a lost frame for a watched row.
        if (node !== null || messageId !== null) {
          const { view, placeholders, text } = readViewport(node);
          const probe = window.__chatScrollProbe;
          const hidden = window.__burstProbe.hiddenRows();
          const ordinalsOf = (ids: readonly string[]): Set<number> =>
            new Set(
              ids.flatMap((id) => {
                const ordinal = probe.ordinalOf(id);
                return ordinal === null ? [] : [ordinal];
              }),
            );
          const agentOrdinals = ordinalsOf(hidden.agent);
          const toolOrdinals = ordinalsOf(hidden.tool);
          const held = probe.hydratedRange()?.spans ?? [];
          const knownHidden = placeholders.filter((element) => {
            const ordinal = Number(element.dataset.ordinal);
            return (
              agentOrdinals.has(ordinal) ||
              (toolOrdinals.has(ordinal) &&
                held.some(
                  (span) =>
                    ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
                ))
            );
          }).length;
          const steerOrdinal = window.__chatScrollProbe.ordinalOf(
            "steered-person-message",
          );
          rememberedSteerOrdinal = steerOrdinal ?? rememberedSteerOrdinal;
          const coverage = probe.hydratedRange();
          const spanOver = (ordinal: number): boolean =>
            (coverage?.spans ?? []).some(
              (span) => ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
            );
          const steerSpanned = steerOrdinal !== null && spanOver(steerOrdinal);
          const siblingOnly =
            steerOrdinal !== null &&
            !steerSpanned &&
            spanOver(steerOrdinal + 1) &&
            !(coverage?.liveMessageIds ?? []).includes(
              "steered-person-message",
            );
          frames.push({
            ...readWatched(node, view),
            invalidated: probe.windowState()?.invalidated === true,
            toolState: toolState(toolOrdinals, spanOver),
            personSeen: text.includes(personText),
            steerSeen: text.includes(steerText),
            steerSpanned,
            steerSiblingOnly: siblingOnly,
            steerPlaceholder:
              rememberedSteerOrdinal !== null &&
              node !== null &&
              node.querySelector(
                `[data-testid="chat-transcript-placeholder-row"][data-ordinal="${String(rememberedSteerOrdinal)}"]`,
              ) !== null,
            t: performance.now() - start,
            placeholdersInView: placeholders.length,
            knownHiddenPlaceholders: knownHidden,
          });
          reindex(siblingOnly);
        }
        if (running) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      window.__tailFrames = {
        frames,
        stop: () => {
          running = false;
        },
      };
    },
    {
      personText: PERSON_TEXT,
      steerText: STEER_TEXT,
      messageId: watchedId,
      reindexOnSibling,
    },
  );
}

async function stopSampling(page: Page): Promise<readonly Frame[]> {
  return page.evaluate(() => {
    const sampler = window.__tailFrames;
    if (sampler === undefined) throw new Error("no sampler");
    sampler.stop();
    return sampler.frames;
  });
}

/** Runs the burst on the page's clock, and resolves after its last step. */
async function runBurst(
  page: Page,
  steps: readonly BurstStep[],
): Promise<void> {
  await page.evaluate((burst) => window.__burstProbe.runBurst(burst), steps);
}

/**
 * The end of the chat, once the burst is over: the page raised nothing, every
 * text the view should show there is drawn with its content, and no
 * placeholder is on screen.
 */
async function expectSuffixDrawn(
  page: Page,
  texts: readonly string[],
): Promise<void> {
  expect(pageErrors, "the page raised no error").toEqual([]);
  for (const text of texts) {
    await expect(page.getByText(text, { exact: false }).first()).toBeVisible();
  }
  await expect
    .poll(() => placeholdersInViewport(page), {
      message: "no placeholder is on screen at the end",
    })
    .toBe(0);
}

async function placeholdersInViewport(page: Page): Promise<number> {
  return page.evaluate(() => {
    const node = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (node === null) return -1;
    const view = node.getBoundingClientRect();
    return Array.from(
      node.querySelectorAll<HTMLElement>(
        '[data-testid="chat-transcript-placeholder-row"]',
      ),
    ).filter((element) => {
      const box = element.getBoundingClientRect();
      return box.bottom > view.top && box.top < view.bottom;
    }).length;
  });
}

let pageErrors: string[] = [];

async function openBots(
  page: Page,
  view: "bots" | "detailed",
  query: string,
): Promise<void> {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await openAtRest(page, `${query}&view=${view}`);
  await page.evaluate(
    (ms) => window.__chatScrollProbe.setHydrationLatency(ms),
    RANGE_LATENCY_MS,
  );
}

test("following the end of a bot's chat, a row the bots view is known not to draw never shows as a placeholder", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY);
  await startSampling(page, null, false);
  await runBurst(page, BURST);
  await expectSuffixDrawn(page, SHOWN_TEXTS);
  await nextFrames(page, 10);
  const frames = await stopSampling(page);

  // Rows outside the eager tail still need a placeholder to load on scroll.
  const anyPlaceholder = frames.filter((frame) => frame.placeholdersInView > 0);
  test.info().annotations.push({
    type: "frames with any placeholder in view",
    description: `${String(anyPlaceholder.length)} of ${String(frames.length)}`,
  });
  expect(frames.length, "frames sampled").toBeGreaterThan(100);
  const knownHidden = frames.filter(
    (frame) => frame.knownHiddenPlaceholders > 0,
  );
  test.info().annotations.push({
    type: "frames with a placeholder for a known-hidden row",
    description: `${String(knownHidden.length)} of ${String(frames.length)}`,
  });
  expect(
    knownHidden.map((frame) => Math.round(frame.t)),
    `frames with a placeholder for a known-hidden row, of ${String(frames.length)}`,
  ).toEqual([]);
});

/** A steer alone: nothing else is appended, so the range for a sibling slice
 *  of the steered turn is the one the host answers first. */
const STEER_ALONE: readonly BurstStep[] = [
  { atMs: 100, op: "steer", text: STEER_TEXT },
];

for (const view of ["bots", "detailed"] as const) {
  test(`in the ${view} view, a person's message steered into a running turn is never a placeholder, through the state where only a sibling slice is served`, async ({
    page,
  }) => {
    await openBots(page, view, QUERY);
    await startSampling(page, null, false);
    await runBurst(page, STEER_ALONE);
    // The sibling slice's range has landed with the person's record, and no
    // span draws the person's row yet ...
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              window.__tailFrames?.frames.some(
                (frame) => frame.steerSiblingOnly,
              ) ?? false,
          ),
        { message: "the sibling-only state is reached" },
      )
      .toBe(true);
    // ... and then the person's own row is served.
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              window.__tailFrames?.frames.some((frame) => frame.steerSpanned) ??
              false,
          ),
        { message: "the person's row is served by its own range" },
      )
      .toBe(true);
    await nextFrames(page, 10);
    const frames = await stopSampling(page);

    expect(pageErrors, "the page raised no error").toEqual([]);
    const seen = frames.filter((frame) => frame.steerPlaceholder);
    expect(
      seen.map((frame) => Math.round(frame.t)),
      `frames with the steered message as a placeholder, of ${String(frames.length)}`,
    ).toEqual([]);
  });
}

test("a running bot keeps its earlier send visible while only the later slice is loaded", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY + "&skeletonChunkMs=100");
  const id = "assistant:turn-burst-1:part:0";
  await startSampling(page, id, false);
  // Hold every request after the first so the gap stays observable across paints.
  await runBurst(page, [
    { atMs: 100, op: "steer-after-send", text: STEER_TEXT },
  ]);
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__tailFrames?.frames.some((frame) => frame.steerSiblingOnly),
      ),
    )
    .toBe(true);
  await nextFrames(page, 10);
  const isServed = () =>
    page.evaluate((key) => {
      const probe = window.__chatScrollProbe;
      const at = probe.ordinalOf(key);
      if (at === null) return null;
      return probe
        .hydratedRange()
        ?.spans.some((span) => span.fromOrdinal <= at && span.toOrdinal > at);
    }, id);
  expect(await isServed()).toBe(false);
  await page.evaluate(() => {
    window.__chatScrollProbe.holdResnapshots();
    window.__chatScrollProbe.reindex();
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__tailFrames?.frames.some((frame) => frame.invalidated),
      ),
    )
    .toBe(true);
  await nextFrames(page, 10);
  await page.evaluate(() => {
    window.__chatScrollProbe.releaseResnapshots();
    window.__chatScrollProbe.releaseRanges();
  });
  await expect.poll(isServed).toBe(true);
  const held = await stopSampling(page);
  const start = held.findIndex((frame) => frame.steerSiblingOnly);
  expect(start).toBeGreaterThanOrEqual(0);
  expect(
    held.slice(start).filter((frame) => frame.invalidated).length,
  ).toBeGreaterThan(1);
  expect(
    held
      .slice(start)
      .filter(
        (frame) =>
          !frame.watchedVisible ||
          !frame.watchedText?.includes("Earlier bot reply"),
      ),
  ).toEqual([]);
  await expectSuffixDrawn(page, ["Earlier bot reply", STEER_TEXT]);
});

for (const mode of ["same", "shrink"] as const) {
  test(`a steered person's row stays visible while a sibling-only index is reissued (${mode})`, async ({
    page,
  }) => {
    await openBots(page, "bots", QUERY);
    // The first range serves only the sibling; a later request for the person's
    // row stays pending long enough for the sampler to reindex on that state.
    await page.evaluate(() =>
      window.__chatScrollProbe.setHydrationLatency(2_000),
    );
    await startSampling(page, "steered-person-message", mode);
    await runBurst(page, STEER_ALONE);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__tailFrames?.frames.some((frame) => frame.invalidated) ??
            false,
        ),
      )
      .toBe(true);
    await nextFrames(page, 10);
    expect(
      await page.evaluate(
        () => window.__chatScrollProbe.windowState()?.invalidated,
      ),
      "the resnapshot is held through the void",
    ).toBe(true);
    await page.evaluate(() => {
      window.__chatScrollProbe.releaseResnapshots();
      window.__chatScrollProbe.releaseRanges();
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const probe = window.__chatScrollProbe;
          const state = probe.windowState();
          const ordinal = probe.ordinalOf("steered-person-message");
          return (
            state?.invalidated === false &&
            state.skeletonComplete &&
            ordinal !== null &&
            state.spans.some(
              (span) => ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
            )
          );
        }),
      )
      .toBe(true);
    await nextFrames(page, 10);
    const frames = await stopSampling(page);
    const start = frames.findIndex((frame) => frame.steerSiblingOnly);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(
      frames
        .slice(start)
        .filter(
          (frame) =>
            !frame.watchedVisible ||
            !frame.watchedText?.includes(STEER_TEXT) ||
            frame.steerPlaceholder,
        ),
      "the steered row stays visible through recovery",
    ).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

test("the person's send and the bot's sends to the person all appear", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY);
  await runBurst(page, BURST);
  await expectSuffixDrawn(page, SHOWN_TEXTS);
  for (const hidden of ["Agent message 1", "Agent message 9"]) {
    await expect(page.getByText(hidden)).toHaveCount(0);
  }
});

test("in the Detailed view every row of the burst draws with its content", async ({
  page,
}) => {
  await openBots(page, "detailed", QUERY);
  await runBurst(page, BURST);
  await expectSuffixDrawn(page, endTexts("detailed"));
});

for (const view of ["bots", "detailed"] as const) {
  test(`in the ${view} view, the person's messages are in the list in every frame once sent, through a newer epoch`, async ({
    page,
  }) => {
    await openBots(page, view, QUERY);
    await startSampling(page, null, false);
    await runBurst(page, BURST);
    await expectSuffixDrawn(page, endTexts(view));
    await nextFrames(page, 10);
    const frames = await stopSampling(page);

    for (const [name, seen] of [
      ["the person's send", (frame: Frame) => frame.personSeen],
      ["the steered message", (frame: Frame) => frame.steerSeen],
    ] as const) {
      const first = frames.findIndex(seen);
      expect(first, `${name} appears`).toBeGreaterThanOrEqual(0);
      const gone = frames
        .slice(first)
        .filter((frame) => !seen(frame))
        .map((frame) => Math.round(frame.t));
      expect(gone, `frames after ${name} appeared without it`).toEqual([]);
    }
  });
}

/** The pill's label while the reader is away from the end. */
async function pillText(page: Page): Promise<string> {
  const pill = page.locator("[data-chat-scroll-pill]");
  return (
    (await pill.getAttribute("data-chat-scroll-pill-state")) ?? ""
  ).replace("-", " ");
}

async function scrollAwayFromEnd(page: Page): Promise<void> {
  await pointAtTranscript(page);
  await wheel(
    page,
    Array.from({ length: 2 }, () => -1000),
    2,
  );
  await nextFrames(page, 2);
  const parked = await restHydrated(page);
  expect(parked.mode).toBe("free-scrolling");
}

/** A bot turn that runs 300 ms and finishes, while the reader is away. */
const TURN: (text: string) => readonly BurstStep[] = (text) => [
  { atMs: 100, op: "turn-start", text },
  { atMs: 400, op: "turn-end", text: "" },
];

test("scrolled up in the bots view, a turn that sends the person a message finishing raises New reply", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY_LIVE);
  await scrollAwayFromEnd(page);

  await runBurst(page, TURN("A reply for the person"));

  await expect.poll(() => pillText(page)).toMatch(/new reply/i);
});

test("scrolled up in the bots view, a turn it hides finishing raises no New reply", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY_LIVE);
  await scrollAwayFromEnd(page);

  await runBurst(page, TURN(""));
  // The host has completed the turn and the list has drawn what followed it.
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__chatScrollProbe
          .frameLog()
          .some((line) => line.includes("turn.completed")),
      ),
    )
    .toBe(true);
  await nextFrames(page, 20);

  expect(await pillText(page)).not.toMatch(/new reply/i);
});

test("following a loaded bot chat, an index-only tool turn keeps the visible tail still without a loading slot", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY);
  const messageId = "message-238";
  const row = page.locator(`[data-row-key][data-message-id="${messageId}"]`);
  await expect(row).toBeVisible();
  const text = await row.textContent();
  expect(text).toContain("Question 119");
  const top = await page.evaluate(
    (id) => window.__chatScrollProbe.rowTop(id),
    messageId,
  );
  if (top === null) throw new Error("no visible tail row");

  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  await startSampling(page, messageId, false);
  await runBurst(page, [{ atMs: 100, op: "tool", text: "" }]);
  const lastToolState = () =>
    page.evaluate(() => window.__tailFrames?.frames.at(-1)?.toolState);
  await expect.poll(lastToolState).toBe("pending");
  // Observe paints while the range is held, then wait for its actual delivery.
  await nextFrames(page, 10);
  await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
  await expect.poll(lastToolState).toBe("loaded");
  await restHydrated(page);
  const frames = await stopSampling(page);
  expect(
    frames.filter(
      (frame) =>
        frame.watchedText !== text ||
        frame.watchedTop === null ||
        Math.abs(frame.watchedTop - top) > 1 ||
        frame.placeholdersInView > 0,
    ),
    "the message stays in place with no loading slot in every frame",
  ).toEqual([]);

  await runBurst(page, [
    { atMs: 100, op: "bot-send", text: "A real bot reply" },
  ]);
  await expectSuffixDrawn(page, ["A real bot reply"]);
});

test("a reader returning to a hidden bot chat stays on the same text after rows append", async ({
  page,
}) => {
  await openBots(page, "bots", QUERY);
  await scrollAwayFromEnd(page);
  const reading = await page.evaluate(() =>
    window.__chatScrollProbe.readingRow(),
  );
  if (reading === null || reading.messageId === null || reading.placeholder) {
    throw new Error("no hydrated reading row");
  }
  const row = page.locator(
    `[data-row-key][data-message-id="${reading.messageId}"]`,
  );
  const text = await row.textContent();
  expect(text?.trim().length).toBeGreaterThan(0);
  await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
  await expect(page.getByTestId("chat-messages-scroll")).toBeHidden();
  await runBurst(page, [
    { atMs: 100, op: "tool", text: "" },
    { atMs: 200, op: "bot-send", text: "Reply while hidden" },
  ]);
  await page.evaluate(() => window.__chatScrollProbe.show());
  await expect
    .poll(() =>
      page.evaluate(() => {
        const probe = window.__chatScrollProbe;
        const ordinal = probe.ordinalOf("assistant:turn-burst-2");
        return (
          ordinal !== null &&
          (probe.hydratedRange()?.spans ?? []).some(
            (span) => ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
          )
        );
      }),
    )
    .toBe(true);
  await expect(row).toBeVisible();
  await restHydrated(page);
  expect(await row.textContent()).toBe(text);
  const after = await page.evaluate(
    (id) => window.__chatScrollProbe.rowTop(id),
    reading.messageId,
  );
  if (after === null) throw new Error("reading row lost on return");
  expect(
    Math.abs(after - reading.offset),
    "the reading row keeps its viewport offset",
  ).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => window.__chatScrollProbe.mode())).toBe(
    "free-scrolling",
  );
  expect(pageErrors).toEqual([]);
});

for (const shrink of [false, true]) {
  test(`an accepted interview answer stays visible through a held reindex ${shrink ? "after an earlier turn is removed" : "at the same length"}`, async ({
    page,
  }) => {
    await openBots(page, "bots", QUERY);
    const answerId = "request-answer:interview-1";
    await page.evaluate(() => {
      window.__chatScrollProbe.holdRanges();
      window.__chatScrollProbe.holdResnapshots();
    });
    await runBurst(page, [
      { atMs: 0, op: "answer", text: "An answer to an earlier request" },
    ]);
    const answer = page.locator(
      `[data-row-key][data-message-id="${answerId}"]`,
    );
    await expect(answer).toBeInViewport();
    await startSampling(page, answerId, false);
    await page.evaluate((dropEarlier) => {
      const probe = window.__chatScrollProbe;
      if (dropEarlier) probe.dropTurn(0);
      else probe.reindex();
    }, shrink);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__tailFrames?.frames.some((frame) => frame.invalidated),
        ),
      )
      .toBe(true);
    await nextFrames(page, 10);
    await page.evaluate(() => {
      window.__chatScrollProbe.releaseResnapshots();
      window.__chatScrollProbe.releaseRanges();
    });
    await expect
      .poll(() =>
        page.evaluate((id) => {
          const probe = window.__chatScrollProbe;
          const ordinal = probe.ordinalOf(id);
          return (
            ordinal !== null &&
            probe.windowState()?.skeletonComplete &&
            probe
              .hydratedRange()
              ?.spans.some(
                (span) =>
                  ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
              )
          );
        }, answerId),
      )
      .toBe(true);
    await expect(answer).toBeInViewport();
    const frames = await stopSampling(page);
    expect(
      frames.filter((frame) => !frame.watchedVisible).map((frame) => frame.t),
    ).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
}

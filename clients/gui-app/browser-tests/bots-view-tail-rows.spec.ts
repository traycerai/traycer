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
    | "tool"
    | "bot-send"
    | "person"
    | "steer"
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
async function startSampling(page: Page): Promise<void> {
  await page.evaluate(
    ({ personText, steerText }) => {
      const frames: Frame[] = [];
      let running = true;
      const start = performance.now();
      const sample = (): void => {
        const node = document.querySelector<HTMLElement>(
          '[data-testid="chat-messages-scroll"]',
        );
        if (node !== null) {
          const view = node.getBoundingClientRect();
          const placeholders = Array.from(
            node.querySelectorAll<HTMLElement>(
              '[data-testid="chat-transcript-placeholder-row"]',
            ),
          ).filter((element) => {
            const box = element.getBoundingClientRect();
            return box.bottom > view.top && box.top < view.bottom;
          });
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
          const coverage = probe.hydratedRange();
          const spanOver = (ordinal: number): boolean =>
            (coverage?.spans ?? []).some(
              (span) => ordinal >= span.fromOrdinal && ordinal < span.toOrdinal,
            );
          const steerSpanned = steerOrdinal !== null && spanOver(steerOrdinal);
          const text = node.textContent;
          frames.push({
            personSeen: text.includes(personText),
            steerSeen: text.includes(steerText),
            steerSpanned,
            steerSiblingOnly:
              steerOrdinal !== null &&
              !steerSpanned &&
              spanOver(steerOrdinal + 1) &&
              !(coverage?.liveMessageIds ?? []).includes(
                "steered-person-message",
              ),
            steerPlaceholder:
              steerOrdinal !== null &&
              node.querySelector(
                `[data-testid="chat-transcript-placeholder-row"][data-ordinal="${String(steerOrdinal)}"]`,
              ) !== null,
            t: performance.now() - start,
            placeholdersInView: placeholders.length,
            knownHiddenPlaceholders: knownHidden,
          });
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
    { personText: PERSON_TEXT, steerText: STEER_TEXT },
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
  await startSampling(page);
  await runBurst(page, BURST);
  await expectSuffixDrawn(page, SHOWN_TEXTS);
  await nextFrames(page, 10);
  const frames = await stopSampling(page);

  // What the view cannot know before a body loads keeps its placeholder, so
  // the count of frames with any placeholder is measured, not bounded.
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
    await startSampling(page);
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
    await startSampling(page);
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
  return (
    (await page.getByRole("button", { name: "Scroll to end" }).textContent()) ??
    ""
  );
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

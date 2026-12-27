import { expect, test, type Page } from "@playwright/test";
import {
  expectAtRest,
  expectPositionKept,
  intentOf,
  readView,
  settle,
  transcriptMounted,
  type ChatScrollView,
  type ReaderIntent,
} from "./support/chat-scroll-oracle";
import {
  open,
  openAtRest,
  pointAtTranscript,
  readingOrdinal,
  restHydrated,
  wheel,
  withTimeline,
} from "./support/chat-scroll-windowed-line";
import { nextFrames } from "./support/fixtures";

/**
 * WINDOWED family of the scroll scenario matrix: the transcript line
 * production renders (`chat-scroll-model.html?line=windowed`), where the
 * scrollback is placeholders the host hydrates as the viewport nears them,
 * and where completions, eviction and remounts turn hydrated rows back into
 * placeholders. Every step asks the model's at-rest questions
 * (`expectAtRest`, `expectPositionKept`); a failure carries the frame
 * timeline and the host's frames.
 */

/** A trackpad flick DOWN: 40 notches of 40px, one per frame, then a
 *  decaying momentum tail. */
async function wheelDownBurst(page: Page): Promise<void> {
  await wheel(
    page,
    [...Array.from({ length: 40 }, () => 40), 30, 20, 12, 6, 3, 2, 1],
    1,
  );
  await nextFrames(page, 1);
}

/** Wheels far up into the scrollback that was cold at mount. */
async function parkInCold(page: Page, steps: number): Promise<ChatScrollView> {
  await pointAtTranscript(page);
  await wheel(
    page,
    Array.from({ length: steps }, () => -1200),
    2,
  );
  await nextFrames(page, 2);
  const view = await restHydrated(page);
  expect(view.mode).toBe("free-scrolling");
  return view;
}

function intentFrom(view: ChatScrollView): ReaderIntent {
  const intent = intentOf(view);
  expect(intent.kind, "the reader is parked away from the tail").toBe("at");
  return intent;
}

async function pickItem(
  page: Page,
  index: number,
): Promise<Extract<ReaderIntent, { kind: "picked" }>> {
  const items = await page.evaluate(() => window.__chatScrollProbe.pickItems());
  const messageId = items.at(index);
  if (messageId === undefined) throw new Error(`no pick item ${String(index)}`);
  await page.evaluate((i) => window.__chatScrollProbe.pick(i), index);
  return { kind: "picked", messageId };
}

/** `remountLater` / `remountMoved` ride the probe outside its declared
 *  contract (both lines add them), so they are reached by name. */
async function remountVia(
  page: Page,
  path: "remountLater" | "remountMoved",
): Promise<void> {
  await page.evaluate((name) => {
    const probe = window.__chatScrollProbe;
    const method: unknown = Reflect.get(probe, name);
    if (typeof method !== "function")
      throw new Error(`no ${name} on the probe`);
    Reflect.apply(method, probe, name === "remountLater" ? [true] : []);
  }, path);
}

/** Records, per painted frame, whether `messageId` is a placeholder. */
async function watchPlaceholder(
  page: Page,
  messageId: string,
): Promise<() => Promise<number>> {
  await page.evaluate((id) => {
    let frames = 0;
    let running = true;
    const tick = (): void => {
      if (!running) return;
      if (window.__chatScrollProbe.isPlaceholder(id) === true) frames += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    Reflect.set(window, "__placeholderWatchStop", () => {
      running = false;
      return frames;
    });
  }, messageId);
  return () =>
    page.evaluate(() => {
      const stop: unknown = Reflect.get(window, "__placeholderWatchStop");
      if (typeof stop !== "function") return -1;
      const frames: unknown = Reflect.apply(stop, window, []);
      return typeof frames === "number" ? frames : -1;
    });
}

test.describe("W1: a reader parked in the cold region through a re-estimate", () => {
  test("a send ~1s after mount holds the reading row", async ({ page }) => {
    const startedAt = await open(page, "");
    await nextFrames(page, 5);
    const parked = await parkInCold(page, 12);
    const intent = intentFrom(parked);
    const elapsed = Date.now() - startedAt;
    test.info().annotations.push({
      type: "send after mount",
      description: `${String(elapsed)}ms`,
    });
    await withTimeline(page, async () => {
      await page.evaluate(() => {
        window.__chatScrollProbe.send("A prompt from the scrollback");
      });
      await nextFrames(page, 9);
      await page.evaluate(() => window.__chatScrollProbe.hostAccept());
      await expectAtRest(
        page,
        intent,
        `W1 send ${String(elapsed)}ms after mount`,
      );
    });
  });

  test("a same-instance remount (remountLater) holds the reading row", async ({
    page,
  }) => {
    await openAtRest(page, "");
    const parked = await parkInCold(page, 40);
    await withTimeline(page, async () => {
      await remountVia(page, "remountLater");
      await nextFrames(page, 30);
      await expectPositionKept(page, parked, "W1 remountLater(true)");
    });
  });

  test("evictCold holds the reading row", async ({ page }) => {
    await openAtRest(page, "");
    const intent = intentFrom(await parkInCold(page, 40));
    await withTimeline(page, async () => {
      await page.evaluate(() => window.__chatScrollProbe.evictCold());
      await nextFrames(page, 30);
      await expectAtRest(page, intent, "W1 evictCold");
    });
  });
});

test("older rows arriving between inline edit focus attempts keep the reading row", async ({
  page,
}) => {
  await open(page, "&view=detailed&mountLater=1");
  await page.evaluate(() => {
    window.__chatScrollProbe.holdRanges();
    window.__chatScrollProbe.mountNow();
  });
  await transcriptMounted(page);
  await settle(page, 12);
  await pointAtTranscript(page);
  await wheel(page, [-350], 0);
  const parked = await settle(page, 12);
  const intent = intentFrom(parked);

  // Opening commits the editor and runs its first focus synchronously.
  // Answer the waiting history request before the next animation frame.
  const first = await page.evaluate(() => {
    const probe = window.__chatScrollProbe;
    probe.openLastEditor();
    const from = probe.hydratedRange()?.spans[0]?.fromOrdinal;
    probe.releaseRanges();
    return from;
  });
  await expectAtRest(page, intent, "history during inline edit");
  const after = await page.evaluate(
    () => window.__chatScrollProbe.hydratedRange()?.spans[0]?.fromOrdinal,
  );
  expect(after, "older messages were loaded").toBeLessThan(first ?? 0);
  await expect(
    page
      .locator('[data-testid="chat-messages-scroll"] [contenteditable="true"]')
      .last(),
  ).toBeFocused();
});

test.describe("W2: a reader parked on rows a completion snapshot dehydrates", () => {
  test("the turn ends and the reading row is held", async ({ page }) => {
    await openAtRest(page, "");
    await pointAtTranscript(page);
    // Up into the tail the bootstrap snapshot hydrated, above its last turns.
    for (let step = 0; step < 60; step += 1) {
      const ordinal = await readingOrdinal(page);
      if (ordinal !== null && ordinal <= 311) break;
      await wheel(page, [-300], 0);
      await nextFrames(page, 2);
    }
    const parked = await restHydrated(page);
    const intent = intentFrom(parked);
    if (intent.kind !== "at") throw new Error("not parked");
    const ordinal = await readingOrdinal(page);
    await withTimeline(page, async () => {
      await page.evaluate(() =>
        window.__chatScrollProbe.startParagraphStream(100),
      );
      await nextFrames(page, 60);
      await page.evaluate(() => window.__chatScrollProbe.stopStream());
      await expectAtRest(
        page,
        intent,
        `W2 after the stream (ordinal ${String(ordinal)})`,
      );
      const stopWatch = await watchPlaceholder(page, intent.messageId);
      await page.evaluate(() => window.__chatScrollProbe.finishTurn());
      await nextFrames(page, 36);
      const placeholderFrames = await stopWatch();
      test.info().annotations.push({
        type: "reading row placeholder frames",
        description: `ordinal ${String(ordinal)}: ${String(placeholderFrames)}`,
      });
      const state = await page.evaluate(() =>
        window.__chatScrollProbe.windowState(),
      );
      await expectAtRest(
        page,
        intent,
        `W2 turn ended (ordinal ${String(ordinal)} was a placeholder for ${String(placeholderFrames)} frames; spans ${JSON.stringify(state?.spans)})`,
      );
    });
  });
});

test.describe("W3: evictCold while the reader is parked", () => {
  for (const latency of [120, 800]) {
    test(`at ${String(latency)}ms latency the reading row is held`, async ({
      page,
    }) => {
      await openAtRest(page, "");
      const intent = intentFrom(await parkInCold(page, 40));
      await page.evaluate(
        (ms) => window.__chatScrollProbe.setHydrationLatency(ms),
        latency,
      );
      await withTimeline(page, async () => {
        await page.evaluate(() => window.__chatScrollProbe.evictCold());
        await page.waitForTimeout(latency);
        await nextFrames(page, 30);
        await expectAtRest(
          page,
          intent,
          `W3 evictCold at ${String(latency)}ms`,
        );
      });
    });
  }
});

test.describe("W4: minimap picks into cold turns", () => {
  test("idle", async ({ page }) => {
    await openAtRest(page, "");
    await withTimeline(page, async () => {
      for (const index of [20, 60, 120]) {
        const intent = await pickItem(page, index);
        await expectAtRest(page, intent, `W4 idle pick ${String(index)}`);
      }
    });
  });

  test("while streaming", async ({ page }) => {
    await openAtRest(page, "");
    await withTimeline(page, async () => {
      await page.evaluate(() => window.__chatScrollProbe.startStream(50));
      await nextFrames(page, 12);
      const intent = await pickItem(page, 30);
      await nextFrames(page, 40);
      await page.evaluate(() => window.__chatScrollProbe.stopStream());
      await expectAtRest(page, intent, "W4 pick 30 while streaming");
    });
  });

  test("a streaming pick holds its landing as the target range hydrates", async ({
    page,
  }) => {
    await openAtRest(page, "");
    await withTimeline(page, async () => {
      // An earlier viewport has already loaded the reply below the pick.
      // It can hold its own position when the intervening rows change size.
      const loadedReply = 63;
      await page.evaluate(
        (ordinal) => window.__chatScrollProbe.holdOrdinal(ordinal),
        loadedReply,
      );
      await expect
        .poll(() =>
          page.evaluate(
            (ordinal) =>
              window.__chatScrollProbe
                .hydratedRange()
                ?.spans.some(
                  ({ fromOrdinal, toOrdinal }) =>
                    fromOrdinal <= ordinal && ordinal < toOrdinal,
                ),
            loadedReply,
          ),
        )
        .toBe(true);
      await page.evaluate(() => {
        const probe = window.__chatScrollProbe;
        probe.holdOrdinal(null);
        probe.holdRanges();
        probe.startStream(50);
      });
      const intent = await pickItem(page, 30);
      const placeholder = (): Promise<boolean | null> =>
        page.evaluate(
          (id) => window.__chatScrollProbe.isPlaceholder(id),
          intent.messageId,
        );
      await expect.poll(placeholder).toBe(true);
      await page.evaluate(() => window.__chatScrollProbe.stopStream());
      await expectAtRest(page, intent, "W4 held target placeholder");
      expect(await placeholder()).toBe(true);
      await page.evaluate(() => {
        window.__chatScrollProbe.startStream(50);
        window.__chatScrollProbe.releaseRanges();
      });
      await expect.poll(placeholder).toBe(false);
      await page.evaluate(() => window.__chatScrollProbe.stopStream());
      await expectAtRest(page, intent, "W4 target range delivered");
    });
  });

  test("a near-tail pick follows its row key when a cold reply above it splits", async ({
    page,
  }) => {
    await openAtRest(page, "&splitTurn=149&tailBytes=256");
    const splitOrdinal = 299;
    const splitReplyIsLoaded = (): Promise<boolean> =>
      page.evaluate((ordinal) => {
        const spans = window.__chatScrollProbe.windowState()?.spans ?? [];
        return spans.some(
          ({ fromOrdinal, toOrdinal }) =>
            fromOrdinal <= ordinal && toOrdinal > ordinal,
        );
      }, splitOrdinal);
    expect(await splitReplyIsLoaded()).toBe(false);
    await page.evaluate((ordinal) => {
      const probe = window.__chatScrollProbe;
      probe.holdRanges();
      probe.holdOrdinal(ordinal);
    }, splitOrdinal);
    await pointAtTranscript(page);
    await wheel(page, [-4200], 0);
    await nextFrames(page, 4);
    await withTimeline(page, async () => {
      const target = await page.evaluate(() => {
        const probe = window.__chatScrollProbe;
        const items = probe.pickItems();
        const messageId = items.at(-1);
        if (messageId === undefined) throw new Error("missing tail user row");
        probe.pick(items.length - 1);
        probe.releaseRangesIn(80);
        return messageId;
      });
      expect(target).toBe("message-318");
      await expect.poll(splitReplyIsLoaded).toBe(true);
      await expectAtRest(
        page,
        { kind: "picked", messageId: target },
        "near-tail pick after the reply splits",
      );
      const targetTop = await page.evaluate(
        (id) => window.__chatScrollProbe.rowTop(id),
        target,
      );
      expect(targetTop).not.toBeNull();
      const top = targetTop ?? 0;
      const { fromEnd } = await readView(page);
      // A target near the tail can land at the bottom clamp instead of 48px.
      const landingError =
        top >= 48 ? Math.min(Math.abs(top - 48), fromEnd) : Math.abs(top - 48);
      expect(
        landingError,
        `target top ${String(top)}, from end ${String(fromEnd)}`,
      ).toBeLessThanOrEqual(2);
    });
  });

  test("within 1s of mount", async ({ page }) => {
    const startedAt = await open(page, "");
    await expect
      .poll(
        () => page.evaluate(() => window.__chatScrollProbe.pickItems().length),
        {
          timeout: 5_000,
        },
      )
      .toBeGreaterThan(100);
    await nextFrames(page, 5);
    await withTimeline(page, async () => {
      const elapsed = Date.now() - startedAt;
      test.info().annotations.push({
        type: "pick after mount",
        description: `${String(elapsed)}ms`,
      });
      const intent = await pickItem(page, 40);
      await expectAtRest(
        page,
        intent,
        `W4 pick 40 ${String(elapsed)}ms after mount`,
      );
    });
  });

  test("two quick picks", async ({ page }) => {
    await openAtRest(page, "");
    await withTimeline(page, async () => {
      await pickItem(page, 20);
      await nextFrames(page, 1);
      const intent = await pickItem(page, 90);
      await expectAtRest(page, intent, "W4 pick 20 then 90 a frame later");
    });
  });

  test("a pick then evictCold", async ({ page }) => {
    await openAtRest(page, "");
    await withTimeline(page, async () => {
      const intent = await pickItem(page, 50);
      await nextFrames(page, 18);
      await page.evaluate(() => window.__chatScrollProbe.evictCold());
      await expectAtRest(page, intent, "W4 pick 50 then evictCold");
    });
  });
});

test.describe("W5: the position family on the windowed line", () => {
  const steps: ReadonlyArray<{
    readonly name: string;
    readonly act: (page: Page) => Promise<void>;
  }> = [
    {
      name: "hide intact → show",
      act: async (page) => {
        await page.evaluate(() => window.__chatScrollProbe.hide("intact"));
        await nextFrames(page, 10);
        await page.evaluate(() => window.__chatScrollProbe.show());
      },
    },
    {
      name: "hide collapse → show",
      act: async (page) => {
        await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
        await nextFrames(page, 10);
        await page.evaluate(() => window.__chatScrollProbe.show());
      },
    },
    {
      name: "remountLater(true)",
      act: (page) => remountVia(page, "remountLater"),
    },
    { name: "remountMoved()", act: (page) => remountVia(page, "remountMoved") },
  ];
  for (const step of steps) {
    test(`${step.name} keeps the position`, async ({ page }) => {
      await openAtRest(page, "");
      const parked = await parkInCold(page, 40);
      await withTimeline(page, async () => {
        await step.act(page);
        await nextFrames(page, 30);
        await expectPositionKept(page, parked, `W5 ${step.name}`);
      });
    });
  }
});

test.describe("W6: a send at the bottom with the dock changing and a wheel-down burst", () => {
  for (const delayMs of [16, 100, 200]) {
    test(`burst ${String(delayMs)}ms after Enter: still following at rest`, async ({
      page,
    }) => {
      await openAtRest(page, "");
      await page.evaluate(() => window.__chatScrollProbe.typeDraft(8));
      await expectAtRest(page, { kind: "tail" }, "W6 the draft grew the dock");
      await pointAtTranscript(page);
      await withTimeline(page, async () => {
        // Enter, and the host's answer on its own clock in the page.
        await page.evaluate(() => {
          const probe = window.__chatScrollProbe;
          probe.send("A new prompt\n\nwith a second paragraph");
          window.setTimeout(() => probe.hostAccept(), 150);
          window.setTimeout(() => probe.assistantStarts(), 300);
          window.setTimeout(() => probe.startParagraphStream(100), 400);
          window.setTimeout(() => probe.stopStream(), 1_400);
        });
        const sentAt = Date.now();
        await page.waitForTimeout(delayMs);
        await wheelDownBurst(page);
        await page.waitForTimeout(Math.max(0, 1_600 - (Date.now() - sentAt)));
        const view = await readView(page);
        await expectAtRest(
          page,
          { kind: "tail" },
          `W6 burst ${String(delayMs)}ms after Enter (mode at stream end: ${String(view.mode)})`,
        );
      });
    });
  }
});

test.describe("W6 control: the same burst into a stream, with no send", () => {
  test("burst into a growing reply: still following at rest", async ({
    page,
  }) => {
    await openAtRest(page, "");
    await pointAtTranscript(page);
    await withTimeline(page, async () => {
      await page.evaluate(() => {
        const probe = window.__chatScrollProbe;
        probe.startParagraphStream(100);
        window.setTimeout(() => probe.stopStream(), 1_000);
      });
      const startedAt = Date.now();
      await page.waitForTimeout(16);
      await wheelDownBurst(page);
      await page.waitForTimeout(Math.max(0, 1_200 - (Date.now() - startedAt)));
      await expectAtRest(
        page,
        { kind: "tail" },
        "W6 control: burst into a stream, no send",
      );
    });
  });
});

test.describe("W7: a following reader at the tail while the skeleton streams in", () => {
  for (const chunkMs of [0, 100]) {
    test(`skeleton chunks ${String(chunkMs)}ms apart: the tail is held for 5s`, async ({
      page,
    }) => {
      await open(page, `&skeletonChunkMs=${String(chunkMs)}`);
      await withTimeline(page, async () => {
        const flips = await page.evaluate(
          () =>
            new Promise<string[]>((resolve) => {
              const seen: string[] = [];
              const startedAt = performance.now();
              const tick = (): void => {
                const probe = window.__chatScrollProbe;
                const g = probe.geometry();
                const mode = probe.mode();
                if (g !== null && mode !== "following-end") {
                  const fromEnd = g.scrollHeight - g.clientHeight - g.scrollTop;
                  seen.push(
                    `${(performance.now() - startedAt).toFixed(0)}ms mode=${String(mode)} fromEnd=${fromEnd.toFixed(0)}`,
                  );
                }
                if (performance.now() - startedAt < 5_000)
                  requestAnimationFrame(tick);
                else resolve(seen);
              };
              requestAnimationFrame(tick);
            }),
        );
        const view = await expectAtRest(
          page,
          { kind: "tail" },
          `W7 chunks ${String(chunkMs)}ms`,
        );
        expect(
          flips,
          `W7 the follow mode flipped while at the tail (fromEnd at rest ${view.fromEnd.toFixed(1)})`,
        ).toEqual([]);
      });
    });
  }
});

for (const [delta, queued] of [
  [120, true],
  [80, true],
  [120, false],
] as const) {
  test(`a native wheel of ${String(delta)} px sent ${queued ? "before" : "after"} the reply grows and older rows load`, async ({
    page,
  }) => {
    await open(page, "&mountLater=1");
    await page.evaluate(() => {
      const probe = window.__chatScrollProbe;
      probe.holdRanges();
      probe.mountNow();
    });
    await transcriptMounted(page);
    await settle(page, 12);
    await page.evaluate(() => window.__chatScrollProbe.grow());
    await expectAtRest(page, { kind: "tail" }, "streaming");
    // Request the preceding page even when viewport prefetch has not run.
    await page.evaluate(() =>
      window.__chatScrollProbe.reportVisibleRange({
        fromOrdinal: 288,
        toOrdinal: 320,
      }),
    );
    await pointAtTranscript(page);
    await wheel(page, [-120], 0);
    const parked = await settle(page, 12);
    expect(parked.fromEnd).toBe(120);

    // Keep the time of input separate from dispatch. Chrome performs the
    // hit test and the scroll, after the list has compensated for history.
    const sent = await page.evaluate(() => {
      const input = performance.now();
      const probe = window.__chatScrollProbe;
      for (let i = 0; i < 3; i++) probe.grow();
      return input;
    });
    const grown = await settle(page, 12);
    expect(grown.fromEnd).toBeGreaterThan(120);
    await page.evaluate(() => window.__chatScrollProbe.releaseRanges());
    const shifted = await settle(page, 12);
    expect(shifted.scrollTop - parked.scrollTop).toBeGreaterThan(
      shifted.clientHeight,
    );
    expect(Math.abs(shifted.fromEnd - grown.fromEnd)).toBeLessThanOrEqual(1);

    const scroller = page.locator('[data-testid="chat-messages-scroll"]');
    const receipt = await scroller.evaluateHandle(
      (node, start) => {
        const time = start ?? performance.now();
        const rect = node.getBoundingClientRect();
        const observed = { timeStamp: -1, writes: 0 };
        node.addEventListener(
          "wheel",
          (e) => {
            if (e.isTrusted) observed.timeStamp = e.timeStamp;
          },
          { capture: true, once: true, passive: true },
        );
        // A correction can land before the first native scroll report.
        // Subtract all announced writes to isolate the wheel itself.
        node.addEventListener("legend-list-scroller-moved", (event) => {
          const detail: unknown = Reflect.get(event, "detail");
          if (
            typeof detail === "object" &&
            detail !== null &&
            "from" in detail &&
            typeof detail.from === "number" &&
            "to" in detail &&
            typeof detail.to === "number"
          )
            observed.writes += detail.to - detail.from;
        });
        return {
          observed,
          time,
          input: {
            x: rect.x + rect.width / 2,
            y: rect.y + rect.height / 2,
            timestamp: (performance.timeOrigin + time) / 1000,
          },
        };
      },
      queued ? sent : null,
    );
    const input = await receipt.evaluate((handle) => handle.input);
    const client = await page.context().newCDPSession(page);
    await client.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...input,
      deltaX: 0,
      deltaY: delta,
    });
    await client.detach();
    const view = await settle(page, 12);
    const { observed, time } = await receipt.jsonValue();
    expect(
      Math.abs(observed.timeStamp - time),
      "trusted wheel kept its input time",
    ).toBeLessThan(1);
    expect(
      view.scrollTop - shifted.scrollTop - observed.writes,
      "native travel before correction",
    ).toBe(delta);
    if (queued && delta === 120) {
      await expectAtRest(page, { kind: "tail" }, "reached the shifted old end");
    } else {
      expect(view.scrollTop - shifted.scrollTop).toBe(delta);
      expect(view.mode).toBe("free-scrolling");
      expect(view.pill).toBe(true);
    }
  });
}

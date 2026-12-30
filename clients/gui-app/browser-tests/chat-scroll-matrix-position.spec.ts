import { test, type Page } from "@playwright/test";
import {
  expectAtRest,
  expectPositionKept,
  intentOf,
  type ChatScrollView,
} from "./support/chat-scroll-oracle";
import {
  HIDE_KINDS,
  type HideKind,
  LINES,
  appendTurn,
  detach,
  hide,
  open,
  show,
  streamFor,
  wheel,
  withTimeline,
} from "./support/chat-scroll-matrix-position";
import { nextFrames } from "./support/fixtures";

/** Returns the live view read immediately before a verified synchronous hide. */
const hideReadingLive = (page: Page, kind: HideKind): Promise<ChatScrollView> =>
  page.evaluate((k) => {
    const probe = window.__chatScrollProbe;
    const geometry = probe.geometry();
    if (geometry === null) throw new Error("no transcript scroll node");
    const view = {
      ...geometry,
      fromEnd:
        geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop,
      mode: probe.mode(),
      pill: probe.pillShown(),
      reading: probe.readingRow(),
    };
    probe.hide(k);
    const scope = document.querySelector<HTMLElement>(
      "[data-chat-keyboard-scroll-scope]",
    );
    if (
      scope === null ||
      (k === "intact"
        ? scope.style.visibility !== "hidden"
        : scope.style.display !== "none")
    ) {
      throw new Error(`hide did not commit in the reading's task (${k})`);
    }
    return view;
  }, kind);

for (const line of LINES) {
  // D1 / D4: following, hidden while a reply streams, shown again.
  for (const kind of HIDE_KINDS) {
    const id = kind === "intact" ? "D1" : "D4";
    test(`${line} ${id}: following, hide ${kind}, stream 1s, show -> tail, following`, async ({
      page,
    }) => {
      await open(page, line);
      await withTimeline(page, async () => {
        await expectAtRest(page, { kind: "tail" }, "start");
        await hide(page, kind);
        await streamFor(page, 40);
        await show(page);
        await expectAtRest(page, { kind: "tail" }, "after show");
      });
    });
  }

  // D2 / D3: detached, hide, (while hidden: nothing | stream | appendTurn), show.
  for (const kind of HIDE_KINDS) {
    const id = kind === "intact" ? "D2" : "D3";
    for (const whileHidden of ["nothing", "stream", "appendTurn"] as const) {
      test(`${line} ${id}: detached, hide ${kind}, ${whileHidden} while hidden, show -> kept`, async ({
        page,
      }) => {
        await open(page, line);
        await withTimeline(page, async () => {
          const before = await detach(page);
          await expectAtRest(page, intentOf(before), "detached");
          await hide(page, kind);
          await nextFrames(page, 6);
          if (whileHidden === "stream") await streamFor(page, 40);
          if (whileHidden === "appendTurn") await appendTurn(page);
          await nextFrames(page, 12);
          await show(page);
          await expectPositionKept(page, before, "after show");
        });
      });
    }
  }

  // D5: hide/show twice.
  for (const kind of HIDE_KINDS) {
    test(`${line} D5: detached, hide ${kind} + show twice -> kept`, async ({
      page,
    }) => {
      await open(page, line);
      await withTimeline(page, async () => {
        const before = await detach(page);
        for (const round of [1, 2]) {
          await hide(page, kind);
          await nextFrames(page, 9);
          await show(page);
          await expectPositionKept(page, before, `round ${String(round)}`);
        }
      });
    });
  }

  // D6: hide before the wheel's scroll has settled; the position the reader
  // actually saw (the live view, read in the same task as the hide, before
  // React commits it) is the one that comes back. The hide follows the
  // wheels' arrival, not their sending: sent before a wheel lands, it reads a
  // view the reader then wheels away from.
  for (const kind of HIDE_KINDS) {
    for (const delayMs of [0, 50, 150]) {
      test(`${line} D6: wheel, hide ${kind} after ${String(delayMs)}ms, show -> the live position at the hide`, async ({
        page,
      }) => {
        await open(page, line);
        await withTimeline(page, async () => {
          await wheel(page, [-600, -600, -400]);
          if (delayMs > 0) await page.waitForTimeout(delayMs);
          const live = await hideReadingLive(page, kind);
          await nextFrames(page, 18);
          await show(page);
          await expectPositionKept(
            page,
            live,
            `live at the hide ${JSON.stringify(live.reading)} fromEnd=${live.fromEnd.toFixed(0)}`,
          );
        });
      });
    }
  }
}

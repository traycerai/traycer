import { test, type Page } from "@playwright/test";
import { expectAtRest, expectPositionKept } from "./support/chat-scroll-oracle";
import {
  LINES,
  REOPENS,
  type Reopen,
  appendTurn,
  detach,
  hide,
  open,
  reopen,
  show,
  streamFor,
  withTimeline,
} from "./support/chat-scroll-matrix-position";
import { nextFrames } from "./support/fixtures";

for (const line of LINES) {
  const tag = (id: string, how: Reopen): string => `${line} ${id}[${how}]`;

  // E1 / E2: detached, then the tile comes back (E1 also with traffic first).
  for (const how of REOPENS) {
    for (const withTraffic of [false, true]) {
      test(`${tag("E1/E2", how)}: detached, reopen${withTraffic ? " after appendTurn + stream" : ""} -> kept`, async ({
        page,
      }) => {
        await open(page, line);
        await withTimeline(page, async () => {
          const before = await detach(page);
          if (withTraffic) {
            await appendTurn(page);
            await streamFor(page, 25);
            await expectPositionKept(page, before, "after traffic");
          }
          await reopen(page, how);
          await expectPositionKept(page, before, "after reopen");
        });
      });
    }
  }

  // E3: following, the tile comes back.
  for (const how of REOPENS) {
    test(`${tag("E3", how)}: following, reopen -> tail, following`, async ({
      page,
    }) => {
      await open(page, line);
      await withTimeline(page, async () => {
        await expectAtRest(page, { kind: "tail" }, "start");
        await reopen(page, how);
        await expectAtRest(page, { kind: "tail" }, "after reopen");
      });
    });
  }

  // E4: detached, collapsed, the tile comes back while hidden, shown.
  for (const how of REOPENS) {
    test(`${tag("E4", how)}: detached, hide collapse, reopen while hidden, show -> kept`, async ({
      page,
    }) => {
      await open(page, line);
      await withTimeline(page, async () => {
        const before = await detach(page);
        await hide(page, "collapse");
        await nextFrames(page, 6);
        await reopen(page, how);
        await nextFrames(page, 18);
        await show(page);
        await expectPositionKept(page, before, "after show");
      });
    });
  }

  // E5: a minimap pick survives the tile coming back, at the reading line.
  for (const how of REOPENS) {
    test(`${tag("E5", how)}: minimap pick, reopen -> the picked turn at 48px`, async ({
      page,
    }) => {
      await open(page, line);
      await withTimeline(page, async () => {
        const items = await page.evaluate(() =>
          window.__chatScrollProbe.pickItems(),
        );
        const messageId = items.at(5);
        if (messageId === undefined)
          throw new Error(`outline has ${String(items.length)} items`);
        await page.evaluate(() => window.__chatScrollProbe.pick(5));
        const intent = { kind: "picked", messageId } as const;
        await expectAtRest(page, intent, "after pick");
        await reopen(page, how);
        await expectAtRest(page, intent, "after reopen");
      });
    });
  }
}

/** Like `reopen`, but presses a non-interactive point on the new tile the
 *  moment its scroll node exists, so the click lands the same task the
 *  restore starts converging. */
const reopenWithClick = (page: Page, how: Reopen): Promise<void> =>
  page.evaluate(
    (h) =>
      new Promise<void>((resolve, reject) => {
        const selector = '[data-testid="chat-messages-scroll"]';
        const old = document.querySelector(selector);
        const name = h === "move" ? "remountMoved" : "remountLater";
        const method: unknown = Reflect.get(window.__chatScrollProbe, name);
        if (typeof method !== "function") {
          reject(new Error(`probe has no ${name}`));
          return;
        }
        Reflect.apply(
          method,
          window.__chatScrollProbe,
          h === "move" ? [] : [h === "evict"],
        );
        const startedAt = performance.now();
        const poll = (): void => {
          const node = document.querySelector(selector);
          if (node !== null && node !== old) {
            const box = node.getBoundingClientRect();
            const target = document.elementFromPoint(
              box.left + 24,
              box.top + box.height / 2,
            );
            const init = {
              bubbles: true,
              cancelable: true,
              pointerId: 1,
              pointerType: "mouse",
            };
            (target ?? node).dispatchEvent(
              new PointerEvent("pointerdown", init),
            );
            (target ?? node).dispatchEvent(new PointerEvent("pointerup", init));
            resolve();
          } else if (performance.now() - startedAt > 3000) {
            reject(new Error("the tile did not mount again"));
          } else {
            requestAnimationFrame(poll);
          }
        };
        requestAnimationFrame(poll);
      }),
    how,
  );

// E9 (ported from chat-scroll-diag-restore-cancel.spec.ts): a click on a
// non-interactive part of a row lands the same task the tile remounts, while
// the restore is still converging. The click must not cancel it.
test("legacy E9[reopen]: detached, reopen, a click on mount during the restore -> kept", async ({
  page,
}) => {
  await open(page, "legacy");
  await withTimeline(page, async () => {
    const before = await detach(page);
    await reopenWithClick(page, "reopen");
    await expectPositionKept(page, before, "after the click on mount");
  });
});

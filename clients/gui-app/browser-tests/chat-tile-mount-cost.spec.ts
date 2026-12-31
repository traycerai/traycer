import {
  expect,
  test,
  type CDPSession,
  type Locator,
  type Page,
} from "@playwright/test";
import { fixture, nextFrames, recordTileCrashes } from "./support/fixtures.ts";
import {
  traceMainThread,
  type MainThreadWork,
} from "./support/main-thread-trace.ts";

/**
 * What a switch to a task whose tile has to be built costs the main thread.
 *
 * `src/__tests__/browser/new-draft-shortcut.tsx` with `&kept=1`: the real
 * `TopLevelTabHost`, `ChatTile` and side strip, two tasks each with a bot's
 * chat of 40 exchanges, an open question and changed files, and only the shown
 * one mounted, so the shortcut that switches builds the arriving tile.
 *
 * A measurement, not a check: it prints what it traced and holds no number to
 * a bound, so it runs only when `CHAT_MOUNT_ROUNDS` says how many rounds to
 * trace: `CHAT_MOUNT_ROUNDS=2 bun run test:browser
 * browser-tests/chat-tile-mount-cost.spec.ts`.
 */

const RECORD = '[data-testid^="stable-tile-surface-record-"]';
const EXCHANGES = 40;
const ROUNDS = process.env.CHAT_MOUNT_ROUNDS;

test.use({ trace: "off", viewport: { width: 1440, height: 900 } });

function shown(page: Page): Locator {
  return page.locator(`${RECORD}[aria-hidden="false"]`);
}

async function openTask(page: Page, digit: 1 | 2, name: string): Promise<void> {
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(`${name} question`);
  const earlier = await page.evaluate<string | null>(
    "window.__newTaskRealScreen.created()?.epicId ?? null",
  );
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    (before) =>
      ![null, before].includes(
        window.__newTaskRealScreen?.created()?.epicId ?? null,
      ),
    earlier,
  );
  if (digit === 1) {
    await page.evaluate(
      "window.__reserved = window.__newTaskRealScreen.reserved()",
    );
    await page.evaluate("window.__newTaskRealScreen.acknowledge()");
    await page.waitForFunction(
      "window.__newTaskRealScreen.claimsFor(window.__reserved.tabId, window.__reserved.epicId) === 1",
    );
    await page.evaluate("window.__newTaskRealScreen.grantOwnership()");
  }
  await page.waitForFunction(
    `window.__newTaskChat.transport().filter((line) => line === "stream:chat.subscribe").length === ${String(digit)}`,
  );
  await page.evaluate("window.__newTaskRealScreen.deliverSnapshot()");
  await page.evaluate("window.__newTaskChat.deliverChatSnapshot()");
  await page.evaluate(
    ([chat, exchanges]) =>
      window.__newTaskChat?.deliverWorkingChat(chat, exchanges),
    [name, EXCHANGES] as const,
  );
  await expect(shown(page)).toContainText(`${name} ${String(EXCHANGES)}`);
  await expect(
    shown(page).getByTestId("chat-dock-requests-chip"),
  ).toBeVisible();
}

/** Switches and waits until the arriving task is drawn and quiet. */
async function switchTo(page: Page, digit: 1 | 2, name: string): Promise<void> {
  // The task left behind is gone, so the one switched to has to be built.
  await expect(page.locator(RECORD)).toHaveCount(1);
  await page.keyboard.press(`Alt+Digit${String(digit)}`);
  await expect(shown(page)).toContainText(`${name} ${String(EXCHANGES)}`);
  await nextFrames(page, 20);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function report(runs: readonly MainThreadWork[]): string {
  const of = (read: (run: MainThreadWork) => number): string =>
    median(runs.map(read)).toFixed(1);
  const sites = new Map<string, { count: number; ms: number }>();
  for (const run of runs)
    for (const { site, count, ms } of run.forcedBy) {
      const own = sites.get(site) ?? { count: 0, ms: 0 };
      sites.set(site, { count: own.count + count, ms: own.ms + ms });
    }
  return [
    `switches: ${String(runs.length)} (medians)`,
    `longest task: ${of((run) => run.longestTaskMs)} ms`,
    `blocked (tasks over 50 ms): ${of((run) => run.blockedMs)} ms`,
    `forced layouts and style recalcs: ${of((run) => run.forced.count)}, ${of((run) => run.forced.ms)} ms`,
    "forced by, per switch:",
    ...Array.from(sites)
      .sort((a, b) => b[1].ms - a[1].ms)
      .map(
        ([site, { count, ms }]) =>
          `  ${(ms / runs.length).toFixed(2).padStart(7)} ms  ${(count / runs.length).toFixed(1).padStart(6)}  ${site}`,
      ),
  ].join("\n");
}

test("building a chat tile on a switch", async ({ page }) => {
  test.skip(ROUNDS === undefined, "a measurement, run by hand");
  const rounds = Number(ROUNDS);
  const crashes = recordTileCrashes(page);
  await page.goto(
    `${fixture("new-draft-shortcut")}?ack=held&started=1&kept=1&strip=left&requests=1&dock=chips`,
  );
  await openTask(page, 1, "First");
  await page.keyboard.press("ControlOrMeta+N");
  await openTask(page, 2, "Second");
  const cdp: CDPSession = await page.context().newCDPSession(page);
  // Each tile's first build loads the code its rows need.
  await switchTo(page, 1, "First");
  await switchTo(page, 2, "Second");

  const runs: MainThreadWork[] = [];
  for (let round = 0; round < rounds; round += 1) {
    runs.push(await traceMainThread(cdp, () => switchTo(page, 1, "First")));
    runs.push(await traceMainThread(cdp, () => switchTo(page, 2, "Second")));
  }
  const text = report(runs);
  test.info().annotations.push({ type: "main thread", description: text });
  process.stdout.write(text + "\n");
  expect(crashes).toEqual([]);
});

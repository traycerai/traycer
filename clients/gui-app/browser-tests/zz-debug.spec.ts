import { test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

test("debug tap", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (m) => { if (m.type() === "log") logs.push(m.text()); });
  await page.goto(`${fixture("task-panel-tabs")}?drawer=1&view=artifacts&tree=1`);
  await page.waitForFunction(() => window.__taskPanelProbe !== undefined);
  await nextFrames(page, 6);
  await page.evaluate(() => {
    for (const type of ["pointerdown", "pointerup", "click"]) {
      document.addEventListener(type, (event) => {
        const el = event.target as HTMLElement;
        console.log(`${type} ${el.tagName} ${el.getAttribute("data-testid") ?? ""} cls=${String(el.getAttribute("class")).slice(0, 40)}`);
      }, true);
    }
  });
  const chev = page.getByTestId("epic-sidebar-item-task-panel-tabs-plan").getByTestId("tree-finger-chevron");
  const at = async (label: string) => {
    const b = await chev.boundingBox();
    const hit = await page.evaluate((box) => { if (!box) return "none"; const e = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2); return `${e?.tagName} ${e?.getAttribute("data-testid") ?? ""}`; }, b);
    logs.push(`${label} box=${JSON.stringify(b)} hit=${hit} items=${await page.locator('[data-testid^="epic-sidebar-item-"]').count()} tiles=${JSON.stringify(await page.evaluate(() => window.__taskPanelProbe?.openedTiles()))}`);
  };
  await at("start");
  await chev.tap({ force: true });
  await page.waitForTimeout(1500);
  await at("after1");
  await chev.tap({ force: true });
  await page.waitForTimeout(1500);
  await at("after2");
  // tap on the ticket row
  const t = page.getByTestId("epic-sidebar-item-task-panel-tabs-ticket");
  logs.push(`ticket box ${JSON.stringify(await t.boundingBox())}`);
  await t.tap({ force: true });
  await page.waitForTimeout(1000);
  logs.push(`close=${String(await page.evaluate(() => window.__taskPanelProbe?.closeCount()))}`);
  console.log("LOGS\n" + logs.join("\n"));
});
declare global { interface Window { __taskPanelProbe?: { readonly closeCount: () => number; readonly openedTiles: () => ReadonlyArray<string> } } }

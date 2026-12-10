import { expect, test } from "@playwright/test";
import type { ViewportProbeWindow } from "./support/artifact-handoff-viewport.ts";
import { fixture } from "./support/fixtures.ts";

test.use({ viewport: { width: 1080, height: 900 } });

for (const scenario of ["mermaid", "table", "index"] as const) {
  test(`keeps the reading position through a ${scenario} handoff`, async ({
    page,
  }) => {
    await page.goto(
      `${fixture("artifact-handoff-viewport")}?scenario=${scenario}`,
    );
    await page.waitForFunction(
      () =>
        (window as ViewportProbeWindow).artifactHandoffViewport?.ready() ===
        true,
    );
    const result = await page.evaluate(() => {
      const probe = (window as ViewportProbeWindow).artifactHandoffViewport;
      if (probe === undefined) throw new Error("Missing viewport probe");
      return probe.run();
    });

    expect(result.retained).toBe(true);
    expect(result.ownsSuccessor).toBe(true);
    expect(result.before[0]).toEqual(result.before[1]);
    expect(result.after[0]).toEqual(result.after[1]);
    expect(result.after[0].top).toBe(result.before[0].top);
    if (scenario === "mermaid") expect(result.atomEdge).toBe(true);
    if (scenario === "table") expect(result.repairAppended).toBe(true);
    if (scenario === "index") {
      expect(result.indexMiss).toBe(true);
      expect(result.after[0].scroll).toBeGreaterThan(result.before[0].scroll);
    }
  });
}

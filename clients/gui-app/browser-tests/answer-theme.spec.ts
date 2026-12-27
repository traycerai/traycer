import { wcagContrast } from "culori";
import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";

for (const state of ["settled", "streaming"]) {
  test(`a ${state} answer follows the active palette in both modes`, async ({
    page,
  }) => {
    await page.goto(
      fixture("chat-turn-parts-stream") +
        (state === "streaming" ? "?answer&stream" : "?answer"),
    );
    const answer = page
      .locator(".md-prose")
      .filter({ has: page.getByRole("heading", { name: "Coastal walk" }) });
    await expect(answer).toBeVisible();
    await expect(answer.locator("[data-md-stable]")).toHaveCount(
      state === "streaming" ? 0 : 1,
    );
    await page.getByText("Thought for 4s").click();
    const thought = page
      .locator(".md-prose")
      .filter({ hasText: "Checking the tide." });
    await expect(thought).toBeVisible();

    for (const preset of ["tokyo-night", "gruvbox"]) {
      for (const mode of ["light", "dark"]) {
        await page.evaluate(`(async () => {
        const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
        useSettingsStore.getState().setTheme(${JSON.stringify(mode)});
        useSettingsStore.getState().setThemePreset(${JSON.stringify(preset)});
      })()`);
        await expect(page.locator("html")).toHaveAttribute(
          "data-theme",
          preset,
        );
        await expect(page.locator("html")).toHaveClass(
          new RegExp(`\\b${mode}\\b`),
        );
        await nextFrames(page, 2);
        const { actual, expected } = await answer.evaluate((root) => {
          const sample = document.body.appendChild(
            document.createElement("span"),
          );
          function token(name: string) {
            sample.style.color = `var(--color-${name})`;
            return getComputedStyle(sample).color;
          }
          const text = token("foreground");
          const muted = token("muted-foreground");
          sample.remove();
          function color(selector: string, pseudo: string | null) {
            const element = root.querySelector(selector);
            if (!element) throw new Error(`Missing answer element ${selector}`);
            return getComputedStyle(element, pseudo).color;
          }
          return {
            actual: {
              text: color("p", null),
              heading: color("h2", null),
              quote: color("blockquote p", null),
              bullet: color("ul li", "::marker"),
            },
            expected: { text, heading: text, quote: muted, bullet: muted },
          };
        });
        await expect(thought.locator("p")).toHaveCSS("color", expected.quote);
        await expect(thought.locator("strong")).toHaveCSS(
          "color",
          expected.quote,
        );
        const links = await answer
          .or(thought)
          .locator("a")
          .evaluateAll((anchors) =>
            anchors.map((anchor) => {
              const style = getComputedStyle(anchor);
              return {
                label: anchor.textContent,
                color: style.color,
                decoration: style.textDecorationLine,
                weight: style.fontWeight,
              };
            }),
          );
        const linkStyle = { decoration: "underline", weight: "500" };
        expect.soft(links, `${preset} ${mode} links`).toEqual([
          { label: "forecast", color: expected.quote, ...linkStyle },
          { label: "high tide", color: expected.quote, ...linkStyle },
          { label: "map", color: expected.text, ...linkStyle },
        ]);
        expect.soft(actual, `${preset} ${mode}`).toEqual(expected);
      }
    }
  });
}

test("a TypeScript name stands out against its code block in Dracula Light", async ({
  page,
}) => {
  await page.goto(fixture("chat-turn-parts-stream") + "?answer");
  // Start in Dracula Dark so an earlier highlight from the default light
  // preset cannot satisfy the contrast check while the new theme loads.
  await page.evaluate(`(async () => {
    document.querySelector("#root").classList.add("task-ground-scope", "canvas-token-scope");
    const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
    useSettingsStore.getState().setThemePreset("dracula");
    useSettingsStore.getState().setTheme("dark");
  })()`);
  await expect(page.locator("pre.shiki.dracula")).toBeVisible();
  await page.evaluate(`(async () => {
    const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
    useSettingsStore.getState().setTheme("light");
  })()`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dracula");
  await expect(page.locator("html")).toHaveClass(/\blight\b/);
  const name = page.locator("pre.shiki:not(.dracula) .line span").filter({
    hasText: /^\s*distance\s*$/,
  });
  await expect(name).toBeVisible();
  const ink = await name.evaluate((node) => getComputedStyle(node).color);
  // The code block is translucent. Sample the paint behind the word.
  const shot = await name.screenshot({
    style: "pre.shiki .line span { color: transparent !important; }",
    animations: "disabled",
  });
  const paper = await page.evaluate(
    async (url) => {
      const image = new Image();
      image.src = url;
      await image.decode();
      const context = document.createElement("canvas").getContext("2d");
      if (!context) throw new Error("Missing canvas");
      context.drawImage(image, 0, 0, 1, 1);
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      return `rgb(${r}, ${g}, ${b})`;
    },
    `data:image/png;base64,${shot.toString("base64")}`,
  );
  expect(wcagContrast(ink, paper)).toBeGreaterThanOrEqual(4.5);
});

import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The packaged renderer and the phone app ship the app's stylesheet through
// `selectorAncestorFilter()`, which spreads Tailwind's and typography's
// wrapped selectors (`:is(& *)`, `:where(& > :not(:last-child))`,
// `:where(ul ul, ol ol)`) into selectors the style engine can file and reject
// cheaply. Rendering must not change. These read the styles the rewritten
// rules produce on real components, in the browser-test server's own build of
// the stylesheet, which runs the plugin.
//
// Drives `src/__tests__/browser/selector-rewrite-styles.html`.

test.use({ viewport: { width: 1000, height: 900 }, actionTimeout: 10_000 });

async function load(page: Page): Promise<void> {
  await page.goto(fixture("selector-rewrite-styles"));
  await expect(page.getByTestId("prose-alone").locator("h1")).toBeVisible();
  await expect(page.getByTestId("menu-item-a")).toBeVisible();
  await expect(page.getByTestId("select-item")).toBeVisible();
  await expect(page.getByTestId("popover")).toBeVisible();
  await nextFrames(page, 2);
}

test("a focused dropdown item's muted descendant takes the accent foreground, and not while unfocused", async ({
  page,
}) => {
  await load(page);
  const color = (testId: string) =>
    page
      .getByTestId(testId)
      .evaluate((element) => getComputedStyle(element).color);
  const accent = await page.getByTestId("menu-item-a").evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--accent-foreground)";
    element.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved;
  });

  await page.getByTestId("menu-item-a").focus();
  await expect(page.getByTestId("menu-item-a")).toBeFocused();

  expect(await color("menu-span-a")).toBe(accent);
  expect(await color("menu-span-b")).not.toBe(accent);
});

test("space-y children take the block margin except the last, and divide-y children their borders", async ({
  page,
}) => {
  await load(page);
  const boxes = (testId: string) =>
    page.getByTestId(testId).evaluate((parent) =>
      Array.from(parent.children).map((child) => {
        const style = getComputedStyle(child);
        return {
          marginTop: style.marginTop,
          marginBottom: style.marginBottom,
          borderBottom: style.borderBottomWidth,
        };
      }),
    );

  expect(await boxes("space")).toEqual([
    { marginTop: "0px", marginBottom: "4px", borderBottom: "0px" },
    { marginTop: "0px", marginBottom: "4px", borderBottom: "0px" },
    { marginTop: "0px", marginBottom: "0px", borderBottom: "0px" },
  ]);
  expect((await boxes("divide")).map((box) => box.borderBottom)).toEqual([
    "1px",
    "1px",
    "0px",
  ]);
});

test("a select item's text span is a flex box", async ({ page }) => {
  await load(page);
  const display = await page.getByTestId("select-item").evaluate((item) => {
    const spans = Array.from(item.children).filter(
      (child) => child.tagName === "SPAN",
    );
    const last = item.lastElementChild;
    if (last === null || last !== spans[spans.length - 1]) {
      throw new Error("the item's last child is not a span");
    }
    return getComputedStyle(last).display;
  });
  expect(display).toBe("flex");
});

test("a nested markdown list keeps typography's margins, and a popover its surface fill", async ({
  page,
}) => {
  await load(page);
  const margins = await page
    .getByTestId("prose-alone")
    .evaluate((container) => {
      const outer = container.querySelector("ul");
      const nested = outer === null ? null : outer.querySelector("ul");
      if (outer === null) throw new Error("no list");
      if (nested === null) throw new Error("no nest");
      const read = (list: Element) => {
        const style = getComputedStyle(list);
        return {
          top: style.marginTop,
          bottom: style.marginBottom,
          fontSize: style.fontSize,
        };
      };
      return { outer: read(outer), nested: read(nested) };
    });
  // Typography gives a list in a list 0.75em above and below, a top-level list 1.25em.
  const em = Number.parseFloat(margins.nested.fontSize);
  expect(Number.parseFloat(margins.nested.top)).toBeCloseTo(0.75 * em, 1);
  expect(Number.parseFloat(margins.nested.bottom)).toBeCloseTo(0.75 * em, 1);
  expect(Number.parseFloat(margins.outer.top)).toBeCloseTo(
    1.25 * Number.parseFloat(margins.outer.fontSize),
    1,
  );

  const fills = await page.evaluate(() => ({
    popover: getComputedStyle(
      document.querySelector('[data-slot="popover-content"]') ?? document.body,
    ).backgroundColor,
    token: getComputedStyle(
      document.querySelector('[data-testid="popover-token"]') ?? document.body,
    ).backgroundColor,
  }));
  expect(fills.popover).toBe(fills.token);
  expect(fills.popover).not.toBe("rgba(0, 0, 0, 0)");
});

test("the page's stylesheet carries the spread selectors, not Tailwind's whole-wrapped ones", async ({
  page,
}) => {
  await load(page);
  const selectors = await page.evaluate(() => {
    const out: string[] = [];
    const visit = (rules: CSSRuleList): void => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) out.push(rule.selectorText);
        if ("cssRules" in rule && rule.cssRules instanceof CSSRuleList) {
          visit(rule.cssRules);
        }
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        visit(sheet.cssRules);
      } catch {
        // A cross-origin sheet has no readable rules.
      }
    }
    return out;
  });
  expect(
    selectors.some((s) =>
      /^:where\(\.space-y-[\w.\\]+\) > :where\(:not\(:last-child\)\)$/.test(s),
    ),
  ).toBe(true);
  expect(
    selectors.filter((s) =>
      /^:where\(\.space-y-[^)]* > :not\(:last-child\)\)$/.test(s),
    ),
  ).toEqual([]);
});

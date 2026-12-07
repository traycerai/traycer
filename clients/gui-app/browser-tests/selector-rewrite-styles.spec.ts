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

test("a nested markdown list keeps typography's margins", async ({ page }) => {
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
});

test("a popover gets the shared surface declarations the rewritten theme-surfaces rule sets", async ({
  page,
}) => {
  await load(page);
  // `PopoverContent` carries `bg-popover` itself, so the fill proves nothing
  // about the rule; the custom property only that rule declares does.
  const surface = await page
    .getByTestId("popover")
    .evaluate((popover) =>
      getComputedStyle(popover).getPropertyValue(
        "--command-surface-background",
      ),
    );
  expect(surface.trim()).toBe("transparent");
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

test("every rule the rewrite changed matches the same elements as before, in Chrome", async ({
  page,
}) => {
  await load(page);
  const report = await page.evaluate(() => {
    const original: unknown = Reflect.get(window, "__originalIndexCss");
    if (typeof original !== "string") throw new Error("no original sheet");
    const before = new CSSStyleSheet();
    before.replaceSync(original.replace(/@import[^;]*;/g, ""));

    // The served rules sit in a style tag on the dev server and in a linked
    // asset, possibly beside other CSS, when bundled. Find them by content:
    // the one run of top-level rules with the original's types and, for style
    // rules, its declarations; the rewrite changes only selector text.
    const originalRules = Array.from(before.cssRules);
    const lineUp = (rules: CSSRule[], at: number): boolean =>
      originalRules.every((x, index) => {
        const y = rules[at + index];
        if (x.constructor !== y.constructor) return false;
        return (
          !(x instanceof CSSStyleRule && y instanceof CSSStyleRule) ||
          x.style.cssText === y.style.cssText
        );
      });
    const places: { sheet: CSSStyleSheet; at: number }[] = [];
    for (const sheet of Array.from(document.styleSheets)) {
      let rules: CSSRule[];
      try {
        rules = Array.from(sheet.cssRules);
      } catch {
        continue;
      }
      for (let at = 0; at + originalRules.length <= rules.length; at += 1) {
        if (lineUp(rules, at)) places.push({ sheet, at });
      }
    }
    if (places.length !== 1) {
      throw new Error(
        `the original's rules line up in ${String(places.length)} places of the page's sheets, not one`,
      );
    }
    const served = Array.from(places[0].sheet.cssRules).slice(
      places[0].at,
      places[0].at + originalRules.length,
    );

    interface Pair {
      readonly before: string;
      readonly after: string;
    }
    const pairs: Pair[] = [];
    const structural: string[] = [];
    let nested = 0;
    const walk = (
      a: ArrayLike<CSSRule>,
      b: ArrayLike<CSSRule>,
      inStyle: boolean,
    ): void => {
      if (a.length !== b.length) {
        structural.push(`${a.length} rules before, ${b.length} after`);
        return;
      }
      for (let index = 0; index < a.length; index += 1) {
        const x = a[index];
        const y = b[index];
        if (x instanceof CSSStyleRule && y instanceof CSSStyleRule) {
          if (inStyle) nested += 1;
          else if (x.selectorText !== y.selectorText) {
            pairs.push({ before: x.selectorText, after: y.selectorText });
          }
          walk(x.cssRules, y.cssRules, true);
        } else if (
          x instanceof CSSGroupingRule &&
          y instanceof CSSGroupingRule
        ) {
          walk(x.cssRules, y.cssRules, inStyle);
        } else if (x.constructor !== y.constructor) {
          structural.push(
            `${x.constructor.name} against ${y.constructor.name}`,
          );
        }
      }
    };
    walk(originalRules, served, false);

    const root = document.documentElement;
    const elements = Array.from(document.querySelectorAll("*"));
    const mismatches: string[] = [];
    const describe = (element: Element): string =>
      `<${element.tagName.toLowerCase()} class="${element.getAttribute("class") ?? ""}">`;
    const check = (theme: string): void => {
      for (const pair of pairs) {
        for (const element of elements) {
          let was: boolean | string;
          let now: boolean | string;
          try {
            was = element.matches(pair.before);
          } catch {
            was = "throws";
          }
          try {
            now = element.matches(pair.after);
          } catch {
            now = "throws";
          }
          if (was !== now) {
            mismatches.push(
              `${theme}: ${describe(element)} ${String(was)} for ${pair.before} but ${String(now)} for ${pair.after}`,
            );
          }
        }
      }
    };
    check("light");
    root.classList.add("dark");
    check("dark");
    root.classList.remove("dark");
    return {
      compiledByTailwind:
        !original.includes('@import "tailwindcss"') &&
        original.includes(".space-y-1"),
      structural,
      differing: pairs.length,
      nested,
      elements: elements.length,
      mismatches: mismatches.slice(0, 20),
    };
  });

  // Guards against a vacuous run: the original is Tailwind's output, the two
  // sheets line up rule for rule, and the rewrite changed a good many rules.
  expect(report.compiledByTailwind).toBe(true);
  expect(report.structural).toEqual([]);
  expect(report.differing).toBeGreaterThan(20);
  expect(report.elements).toBeGreaterThan(100);
  expect(report.mismatches).toEqual([]);
});

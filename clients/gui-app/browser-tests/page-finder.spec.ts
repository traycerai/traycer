import { expect, test, type Page } from "@playwright/test";

import {
  createPageFinder,
  type PageFinder,
  type PageFindPosition,
} from "../src/lib/sandbox/page-finder.ts";
import { chromeLaunchOptions, nextFrames } from "./support/fixtures.ts";

// What the finder promises about an agent's page: which words count, that the
// count, the paint and the stops agree, that every stop can be seen, and that
// the page itself never notices. All of it needs real layout and highlights.
// The finder goes into each page as source, the way the app puts it into a
// served page, so it must still work with nothing around it.

declare global {
  interface Window {
    pageFinder: PageFinder;
    /** Each position the finder reported on its own, after the page changed. */
    pageFindRecounts: PageFindPosition[];
  }
}

// Headless Chrome hides scrollbars. Here they take room, as they do on Windows
// and Linux, so a hit can end up under one.
test.use({
  viewport: { width: 800, height: 500 },
  launchOptions: {
    ...chromeLaunchOptions([]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

const FINDER_SCRIPT = `window.pageFindRecounts = [];
window.pageFinder = (${createPageFinder.toString()})((position) => window.pageFindRecounts.push(position));`;

async function openPage(page: Page, html: string): Promise<void> {
  await page.setContent(`<!doctype html><meta charset="utf-8">${html}`);
  await page.addScriptTag({ content: FINDER_SCRIPT });
}

function search(
  page: Page,
  query: string,
  matchCase: boolean,
): Promise<PageFindPosition> {
  return page.evaluate(
    (args) => window.pageFinder.search(args.query, args.matchCase, null),
    { query, matchCase },
  );
}

function step(page: Page, direction: 1 | -1): Promise<PageFindPosition> {
  return page.evaluate((way) => window.pageFinder.step(way), direction);
}

/**
 * Every highlighted hit in page order, each named by the id around it. A hit
 * with no id around it is named by its element, never left `undefined`:
 * `toEqual` lets trailing `undefined`s through.
 */
function paintedPlaces(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(CSS.highlights.values())
      .flatMap((highlight) => Array.from(highlight))
      .filter((range): range is Range => range instanceof Range)
      .sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b))
      .map((range) => {
        const holder = range.startContainer.parentElement;
        return holder?.closest("[id]")?.id ?? `in ${String(holder?.nodeName)}`;
      }),
  );
}

interface CurrentHit {
  /**
   * The id around it when the reader can see it: whatever lies on top at both
   * its corners is the element holding it. Off the window, clipped by a panel or
   * under something sticky, it reads as where it is instead.
   */
  readonly place: string;
  /** Its middle, in px from the top of the window. */
  readonly middle: number;
}

function currentHit(page: Page): Promise<CurrentHit> {
  return page.evaluate(() => {
    const [hit, ...more] = Array.from(
      CSS.highlights.get("traycer-find-current") ?? [],
    );
    if (!(hit instanceof Range) || more.length > 0)
      return { place: "not one current", middle: 0 };
    const holder = hit.startContainer.parentElement;
    const box = hit.getBoundingClientRect();
    const seen = [
      [box.left + 1, box.top + 1],
      [box.right - 1, box.bottom - 1],
    ].every(([x, y]) => holder?.contains(document.elementFromPoint(x, y)));
    return {
      place: seen
        ? (holder?.closest("[id]")?.id ?? "unnamed")
        : `out of sight at ${String(box.x)},${String(box.y)}`,
      middle: (box.top + box.bottom) / 2,
    };
  });
}

const COUNTING: ReadonlyArray<{
  readonly claim: string;
  readonly query: string;
  readonly html: string;
  /** The id around each hit a person would count, in page order. */
  readonly hits: ReadonlyArray<string>;
}> = [
  {
    claim:
      "a phrase dressed in bold, a link or a boxless wrapper is one hit each",
    query: "green apple",
    html: `
      <p id="bold">The <b>green</b> apple is ripe.</p>
      <p id="link">A <a href="#x">green app</a>le fell.</p>
      <p id="boxless">One <span style="display:contents">green </span>apple.</p>`,
    hits: ["bold", "link", "boxless"],
  },
  {
    claim:
      "a phrase never runs on into the next paragraph, item, cell or line break",
    query: "green apple",
    // Each element starts its own source line: glued words would match no
    // phrase whether or not the finder keeps them apart.
    html: `
      <p>green</p>
      <p>apple</p>
      <ul>
        <li>green</li>
        <li>apple</li>
      </ul>
      <table><tr>
        <td>green</td>
        <td>apple</td>
      </tr></table>
      <div style="display:flex">
        <span>green</span>
        <span>apple</span>
      </div>
      <p>green<br>
        apple</p>
      <p id="whole">A green apple.</p>`,
    hits: ["whole"],
  },
  {
    claim:
      "line breaks and runs of spaces in the source read as the space typed",
    query: "green apple",
    html: `
      <p id="wrapped">green
         apple</p>
      <p id="spaced">green      apple</p>`,
    hits: ["wrapped", "spaced"],
  },
  {
    claim: "what display or visibility hides is not counted",
    query: "apple",
    html: `
      <p id="plain">apple</p>
      <p style="display:none">apple</p>
      <p hidden>apple</p>
      <p style="visibility:hidden">apple
        <span id="shown-again" style="visibility:visible">apple</span></p>`,
    hits: ["plain", "shown-again"],
  },
  {
    claim: "text cut off by a box that hides its overflow is not a hit",
    query: "apple",
    html: `
      <style>
        .sr { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0) }
        .clamp { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:1; overflow:hidden }
        .ellipsis { width:120px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
      </style>
      <p id="plain">apple</p>
      <span class="sr">apple</span>
      <div style="height:0; overflow:hidden"><p>apple</p></div>
      <div style="max-height:0; overflow:hidden"><p>apple</p></div>
      <div style="width:0; height:40px; overflow:hidden">apple</div>
      <div id="card" style="overflow:hidden; border-radius:6px">apple</div>
      <div id="clamped" class="clamp">apple on the first line<br>apple on a cut off one</div>
      <div id="shortened" class="ellipsis">apple, then a long tail that ends in apple</div>`,
    hits: ["plain", "card", "clamped", "shortened"],
  },
  {
    claim: "a body with no height around a scrolling panel is still searched",
    query: "apple",
    html: `
      <body style="overflow:hidden; height:0; margin:0">
        <div style="position:absolute; inset:0; overflow:auto"><p id="panel">apple</p></div>
      </body>`,
    hits: ["panel"],
  },
  {
    claim:
      "a dashboard keeps the hits down its panel and drops one below a window that cannot scroll",
    query: "apple",
    html: `
      <style>html, body { height:100%; margin:0; overflow:hidden }</style>
      <div style="height:100%; overflow:auto">
        <p id="first">apple</p>
        <div style="height:2000px"></div>
        <p id="below">apple</p>
      </div>
      <footer>apple</footer>`,
    hits: ["first", "below"],
  },
  {
    claim:
      "a window that hides its sideways overflow drops a hit off to the right, not one far down",
    query: "apple",
    html: `
      <style>body { overflow-x:hidden }</style>
      <p id="first">apple</p>
      <p style="position:absolute; left:3000px">apple</p>
      <div style="height:2000px"></div>
      <p id="below">apple</p>`,
    hits: ["first", "below"],
  },
  {
    claim: "form fields and a drawing's title or description are not page text",
    query: "apple",
    // Text that is never drawn has its box at the window's corner, so only an
    // element covering that corner shows whether it was read.
    html: `
      <p id="plain">apple</p>
      <input value="apple">
      <select><option>apple</option></select>
      <textarea style="position:absolute; top:0; left:0">apple</textarea>
      <svg style="position:absolute; top:0; left:0" width="80" height="20">
        <title>apple</title><desc>apple</desc>
      </svg>`,
    hits: ["plain"],
  },
  {
    claim: "words drawn in an SVG, in an inline chip, faded or covered count",
    query: "green apple",
    html: `
      <svg width="120" height="30"><text id="drawn" y="20">green apple</text></svg>
      <p id="chip">A green <span style="display:inline-block; padding:0 6px; border:1px solid">apple</span> here.</p>
      <p id="faded" style="opacity:0">green apple</p>
      <div style="position:relative">
        <p id="covered">green apple</p>
        <div style="position:absolute; inset:0; background:white"></div>
      </div>`,
    hits: ["drawn", "chip", "faded", "covered"],
  },
  {
    claim: "straight quotes typed find the curly ones on the page",
    query: `week's "best"`,
    html: `
      <p id="curly">The week’s “best” apple.</p>
      <p id="straight">The week's "best" apple.</p>`,
    hits: ["curly", "straight"],
  },
  {
    claim: "curly quotes pasted into the box find the straight ones too",
    query: "week’s “best”",
    html: `
      <p id="curly">The week’s “best” apple.</p>
      <p id="straight">The week's "best" apple.</p>`,
    hits: ["curly", "straight"],
  },
  {
    claim: "every character typed stands for itself",
    query: "a.b[0]",
    html: `<p>axb0</p><p id="literal">Read a.b[0] first.</p>`,
    hits: ["literal"],
  },
];

for (const { claim, query, html, hits } of COUNTING) {
  test(claim, async ({ page }) => {
    await openPage(page, html);
    await search(page, query, false);

    expect(await paintedPlaces(page)).toEqual(hits);
  });
}

test("a caption placed outside a box that hides its overflow is a hit, what such a box cuts is not", async ({
  page,
}) => {
  await openPage(
    page,
    `<style>
       .clamp { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:1; overflow:hidden }
       .ellipsis { width:120px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
     </style>
     <figure style="position:relative; height:200px">
       <div style="width:220px; height:60px; overflow:hidden">
         <p id="screen">apple</p>
         <span id="caption" style="position:absolute; left:0; top:120px">apple</span>
       </div>
     </figure>
     <div id="clamped" class="clamp">apple on the first line<br>apple on a cut off one</div>
     <div id="shortened" class="ellipsis">apple, then a long tail that ends in apple</div>`,
  );

  expect(await search(page, "apple", false)).toMatchObject({ total: 4 });
  expect(await paintedPlaces(page)).toEqual([
    "screen",
    "caption",
    "clamped",
    "shortened",
  ]);

  await step(page, 1);
  expect((await currentHit(page)).place).toBe("caption");
});

test("a fixed drawer parked off screen is not a hit, a fixed bar on screen is one and leaves the page still", async ({
  page,
}) => {
  await openPage(
    page,
    `<style>body { overflow-x:hidden }</style>
     <p id="first">apple</p>
     <nav style="position:fixed; top:0; right:-320px; width:300px">apple</nav>
     <nav style="position:fixed; top:0; left:0; width:300px; transform:translateX(-100%)">apple</nav>
     <div id="bar" style="position:fixed; bottom:0; left:0">apple</div>
     <div style="height:2000px"></div>`,
  );

  expect(await search(page, "apple", false)).toMatchObject({ total: 2 });
  expect(await paintedPlaces(page)).toEqual(["first", "bar"]);

  await step(page, 1);
  expect((await currentHit(page)).place).toBe("bar");
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test("the finder's own block mark in a query finds nothing and breaks nothing", async ({
  page,
}) => {
  // The object replacement character stands between blocks in the page's text,
  // and words copied from an app with an inline image carry one.
  await openPage(page, `<p id="word">apple</p><p>ap<br>ple</p>`);

  for (const query of ["\uFFFC", "ap\uFFFCple"])
    expect(await search(page, query, false)).toMatchObject({ total: 0 });
  await search(page, "apple", false);
  expect(await paintedPlaces(page)).toEqual(["word"]);
});

test("match case holds the search to the capitals typed", async ({ page }) => {
  await openPage(page, `<p id="capital">Apple</p><p id="small">apple</p>`);

  await search(page, "Apple", false);
  expect(await paintedPlaces(page)).toEqual(["capital", "small"]);

  await search(page, "Apple", true);
  expect(await paintedPlaces(page)).toEqual(["capital"]);
});

test("the count, the highlights and the stops are one number, wrapping both ways", async ({
  page,
}) => {
  await openPage(
    page,
    `<h2 id="a">Apple</h2>
     <ul><li id="b">apple</li><li id="c">pear and apple</li></ul>
     <details><summary>More</summary><p id="d">apple</p></details>
     <svg width="80" height="20"><text id="e" y="15">apple</text></svg>`,
  );
  const places = ["a", "b", "c", "d", "e"];

  expect(await search(page, "apple", false)).toMatchObject({
    current: 1,
    total: 5,
  });
  expect(await paintedPlaces(page)).toEqual(places);

  const stops: { readonly current: number; readonly place: string }[] = [];
  for (const direction of [1, 1, 1, 1, 1, -1, -1, -1, -1, -1] as const) {
    const { current } = await step(page, direction);
    stops.push({ current, place: (await currentHit(page)).place });
  }

  expect(stops.map((stop) => stop.current)).toEqual([
    2, 3, 4, 5, 1, 5, 4, 3, 2, 1,
  ]);
  expect(stops.map((stop) => stop.place)).toEqual([
    "b",
    "c",
    "d",
    "e",
    "a",
    "e",
    "d",
    "c",
    "b",
    "a",
  ]);
  expect(await paintedPlaces(page)).toEqual(places);
});

test("every stop is in sight: far down, inside panels, off to the side, clear of a sticky header", async ({
  page,
}) => {
  await openPage(
    page,
    `<style>
       html, div, pre { scroll-behavior: smooth }
       header { position: sticky; top: 0; height: 80px; background: white }
     </style>
     <header>Report</header>
     <p id="top">apple</p>
     <div style="height:100px; overflow:auto">
       <div style="height:600px"></div><p id="panel">apple</p>
     </div>
     <pre id="aside" style="overflow:auto">${"x".repeat(300)} apple</pre>
     <p id="long" style="width:200px">${"word ".repeat(600)}apple</p>
     <div style="height:2000px"></div>
     <p id="bottom">apple</p>
     <div style="height:2000px"></div>`,
  );

  const stops = [
    { ...(await search(page, "apple", false)), ...(await currentHit(page)) },
  ];
  for (const direction of [1, 1, 1, 1, 1, -1, -1, -1, -1, -1] as const) {
    stops.push({
      ...(await step(page, direction)),
      ...(await currentHit(page)),
    });
  }

  // The app scrolls a tall board by this, from outside the page.
  for (const stop of stops) expect(stop.shownAt).toBeCloseTo(stop.middle, 0);
  expect(stops.map((stop) => stop.place)).toEqual([
    "top",
    "panel",
    "aside",
    "long",
    "bottom",
    "top",
    "bottom",
    "long",
    "aside",
    "panel",
    "top",
  ]);
});

for (const zoom of [0.5, 1, 1.5, 2]) {
  test(`at ${String(zoom * 100)}% zoom the count holds and a hit down a panel is still reached`, async ({
    page,
  }) => {
    await openPage(
      page,
      `<p id="plain">apple</p>
       <div id="card" style="overflow:hidden; border-radius:6px">apple</div>
       <div style="width:1px; height:1px; overflow:hidden">apple</div>
       <div style="height:150px; overflow:auto">
         <div style="height:600px"></div>
         <p id="deep">apple</p>
         <div style="height:600px"></div>
       </div>`,
    );
    // The app's helper zooms a page this way.
    await page.locator("body").evaluate((body, factor) => {
      body.style.zoom = String(factor);
    }, zoom);

    expect(await search(page, "apple", false)).toMatchObject({ total: 3 });
    await step(page, 1);
    await step(page, 1);
    expect((await currentHit(page)).place).toBe("deep");
  });
}

test("no box the reader cannot scroll is moved by a search, its steps or the clear", async ({
  page,
}) => {
  await openPage(
    page,
    `<style>
       .shell { height:100px; overflow:hidden }
       .clamp { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:1; overflow:hidden }
       .ellipsis { width:120px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
     </style>
     <div class="shell"><div style="height:60px"></div><p>apple</p><div style="height:300px"></div></div>
     <div class="clamp">apple on the first line<br>apple on a cut off one</div>
     <div class="ellipsis"><b>apple</b>, then a long tail that ends in <b>apple</b></div>
     <div style="height:2000px"></div>
     <p>apple</p>`,
  );

  expect(await search(page, "apple", false)).toMatchObject({ total: 4 });
  for (const direction of [1, 1, 1, 1] as const) await step(page, direction);
  await page.evaluate(() => window.pageFinder.clear());

  expect(
    await page
      .locator(".shell, .clamp, .ellipsis")
      .evaluateAll((boxes) =>
        boxes.map((box) => `${box.scrollLeft},${box.scrollTop}`),
      ),
  ).toEqual(["0,0", "0,0", "0,0"]);
});

test("a hit on screen in a sticky header leaves the page still, one further down is brought in", async ({
  page,
}) => {
  await openPage(
    page,
    `<style>.stuck { position:sticky; top:0; background:white }</style>
     <header class="stuck" id="top">apple</header>
     <div style="height:1500px"></div>
     <section><h2 class="stuck" id="later">apple</h2><div style="height:1500px"></div></section>`,
  );
  await page.evaluate(() => window.scrollTo(0, 500));

  await search(page, "apple", false);
  expect((await currentHit(page)).place).toBe("top");
  expect(await page.evaluate(() => window.scrollY)).toBe(500);

  await step(page, 1);
  expect((await currentHit(page)).place).toBe("later");
});

test("a hit off to the side is not left under a panel's scrollbar", async ({
  page,
}) => {
  await openPage(
    page,
    `<style>
       ::-webkit-scrollbar { width:40px; height:40px }
       ::-webkit-scrollbar-thumb { background:gray }
     </style>
     <div id="panel" style="width:300px; height:150px; overflow:scroll; white-space:pre">${"x".repeat(100)} <span id="aside">apple</span> ${"x".repeat(100)}</div>`,
  );
  // Without a scrollbar that takes room there is nothing to hide under.
  expect(
    await page
      .locator("#panel")
      .evaluate(
        (panel) => panel.getBoundingClientRect().width - panel.clientWidth,
      ),
  ).toBe(40);

  await search(page, "apple", false);

  expect((await currentHit(page)).place).toBe("aside");
});

test("a hit in a closed fold counts and opens it when reached, one in a summary opens nothing", async ({
  page,
}) => {
  await openPage(
    page,
    `<details id="outer"><summary id="heading">apple</summary>
       <details id="inner"><summary>More</summary><p id="folded">apple</p></details>
     </details>`,
  );
  const openFolds = (): Promise<string[]> =>
    page
      .locator("details[open]")
      .evaluateAll((folds) => folds.map((fold) => fold.id));

  expect(await search(page, "apple", false)).toMatchObject({
    current: 1,
    total: 2,
  });
  expect(await openFolds()).toEqual([]);

  await step(page, 1);
  expect(await openFolds()).toEqual(["outer", "inner"]);
  expect((await currentHit(page)).place).toBe("folded");
});

test("the page sees nothing of a search, a step or a clear but the fold opening", async ({
  page,
}) => {
  await openPage(
    page,
    `<p id="words">Selected words about an apple.</p>
     <button>Focused</button>
     <details><summary>More</summary><p>Another apple.</p></details>`,
  );
  await page.locator("button").focus();
  await page
    .locator("#words")
    .evaluate((words) => getSelection()?.selectAllChildren(words));
  // The setup's own focus and selection events, delivered before the watch.
  await nextFrames(page, 2);
  const noticed = await page.evaluateHandle(() => {
    const seen: string[] = [];
    new MutationObserver((records) => {
      for (const record of records)
        seen.push(
          `${record.type} ${record.attributeName ?? ""} ${record.target.nodeName}`,
        );
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    for (const type of [
      "selectionchange",
      "toggle",
      "focus",
      "blur",
      "focusin",
      "focusout",
      "keydown",
      "keyup",
      "beforeinput",
      "input",
      "change",
    ])
      window.addEventListener(type, () => seen.push(type), true);
    return seen;
  });

  await search(page, "apple", false);
  await step(page, 1);
  await step(page, 1);
  await page.evaluate(() => window.pageFinder.clear());
  await nextFrames(page, 2);

  expect((await noticed.jsonValue()).sort()).toEqual([
    "attributes open DETAILS",
    "toggle",
  ]);
});

test("a page that changes is counted again, keeping the current hit and the reader's place", async ({
  page,
}) => {
  // With no scroll anchoring of Chrome's own, only the finder could move the view.
  await openPage(
    page,
    `<style>html { overflow-anchor: none }</style>
     <p id="first">apple</p><p id="kept">green apple</p>
     <p id="later" hidden>apple</p><div style="height:2000px"></div>`,
  );
  await search(page, "apple", false);
  await step(page, 1);
  await page.evaluate(() => window.scrollTo(0, 900));
  const reported = (): Promise<PageFindPosition | undefined> =>
    page.evaluate(() => window.pageFindRecounts.at(-1));

  await page.evaluate(() =>
    document.body.insertAdjacentHTML("afterbegin", `<p id="new">apple</p>`),
  );
  // A recount brings nothing into view, so it names no spot.
  const recounted = (current: number, total: number): PageFindPosition => ({
    current,
    total,
    shownAt: null,
  });
  await expect.poll(reported).toEqual(recounted(3, 3));

  await page.locator("#later").evaluate((p) => p.removeAttribute("hidden"));
  await expect.poll(reported).toEqual(recounted(3, 4));

  // Typed in front of the current word, inside its own text node.
  await page.locator("#kept").evaluate((p) => {
    if (!(p.firstChild instanceof Text)) throw new Error("no text node");
    p.firstChild.insertData(0, "apple ");
  });
  await expect.poll(reported).toEqual(recounted(4, 5));

  await page.locator("#kept").evaluate((p) => p.remove());
  await expect.poll(reported).toEqual(recounted(3, 3));
  expect(await paintedPlaces(page)).toEqual(["new", "first", "later"]);
  expect(await page.evaluate(() => window.scrollY)).toBe(900);
});

test("a narrower window is counted again: an ellipsis cuts off more", async ({
  page,
}) => {
  await openPage(
    page,
    `<div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis">
       apple, and after a long run of other words, one more apple</div>`,
  );
  expect(await search(page, "apple", false)).toMatchObject({ total: 2 });

  await page.setViewportSize({ width: 200, height: 500 });

  await expect
    .poll(() => page.evaluate(() => window.pageFindRecounts.at(-1)))
    .toMatchObject({ current: 1, total: 1 });
});

test("clear takes every highlight off and stops watching the page", async ({
  page,
}) => {
  await page.clock.install();
  await openPage(page, `<p>apple</p><p>apple</p>`);
  await search(page, "apple", false);
  expect(await paintedPlaces(page)).toHaveLength(2);

  await page.evaluate(async () => {
    // A recount is waiting when the bar closes, and the page goes on changing.
    document.body.append("apple");
    await Promise.resolve();
    window.pageFinder.clear();
    document.body.append("apple");
  });
  // Nor does a resize bring anything back.
  const resized = page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        window.addEventListener("resize", () => resolve(), { once: true });
      }),
  );
  await page.setViewportSize({ width: 600, height: 500 });
  await resized;
  await page.clock.runFor(1_000);

  expect(await paintedPlaces(page)).toEqual([]);
  expect(await page.evaluate(() => window.pageFindRecounts)).toEqual([]);
});

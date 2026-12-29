import { readFileSync } from "node:fs";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";

import type { DrawingFixture } from "../src/__tests__/browser/element-drawing-fixture.ts";
import { CANVAS_PICTURE } from "../src/lib/sandbox/canvas-bridge.ts";
import { fixture } from "./support/fixtures.ts";
import { photo } from "./support/photo.ts";

// Browser regression: the picture a framed page draws of one of its elements,
// for the card a person sends to a bot. The drawing is a copy of the page made
// into an image, so only a browser can tell what comes out: single pixels of
// the picture say whether each thing is in it as the page shows it, and a thing
// a copy could only imitate gets no picture at all.

test.use({
  viewport: { width: 1000, height: 800 },
  actionTimeout: 10_000,
  // A screen of two pixels to the CSS pixel. Chrome itself is told, since
  // Playwright's `deviceScaleFactor` does not reach a sandboxed frame.
  launchOptions: async ({ launchOptions }, provide) => {
    await provide({
      ...launchOptions,
      args: ["--force-device-scale-factor=2"],
    });
  },
});

const OWN = "https://drawing.traycer-artifact.invalid";
/** Another site, which does not let the page read its files. */
const ELSEWHERE = "https://elsewhere.invalid";
/** Unlike the dark canvas the frame's theme paints, so it can be told. */
const BACKDROP = "rgb(10, 80, 10)";
/** The page around an element that its picture takes in, and pixels for each. */
const MARGIN = 20;
const SCALE = 2;

interface FixtureWindow extends Window {
  __drawing?: DrawingFixture;
}

interface Served {
  readonly type: string;
  readonly body: string | Buffer;
}

interface OpenPage {
  readonly frame: FrameLocator;
  readonly draw: (tid: string, tagName: string) => Promise<string | null>;
}

/** A plain picture file of one colour. */
async function colourFile(page: Page, colour: string): Promise<Served> {
  const data = await page.evaluate((fill) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("no 2d context");
    context.fillStyle = fill;
    context.fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(",")[1];
  }, colour);
  return { type: "image/png", body: Buffer.from(data, "base64") };
}

/** A font file the app ships, for a page that brings its own. */
function figtree(): Served {
  return {
    type: "font/woff2",
    body: readFileSync(
      new URL(
        "../node_modules/@fontsource-variable/figtree/files/figtree-latin-wght-normal.woff2",
        import.meta.url,
      ),
    ),
  };
}

/** Frames the HTML as the app's board, beside the files it names. */
async function openPage(
  page: Page,
  input: {
    readonly html: string;
    readonly kind: "board" | "page";
    readonly size: { readonly width: number; readonly height: number };
    readonly files: Readonly<Record<string, Served>>;
    readonly limit: "app" | "unhurried";
  },
): Promise<OpenPage> {
  const served = await page.evaluate(
    ({ html, kind, limit }) =>
      (window as FixtureWindow).__drawing?.documentOf(html, kind, limit),
    { html: input.html, kind: input.kind, limit: input.limit },
  );
  if (served === undefined) throw new Error("the fixture is not there");
  const files: Readonly<Record<string, Served>> = {
    ...input.files,
    "page.html": { type: "text/html; charset=utf-8", body: served },
  };
  await page.route(`${OWN}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!Object.hasOwn(files, name)) {
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    await route.fulfill({
      contentType: files[name].type,
      // As the desktop serves an artifact's files.
      headers: {
        "Content-Security-Policy":
          "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'none'; base-uri 'none'",
        "Access-Control-Allow-Origin": "*",
      },
      body: files[name].body,
    });
  });
  await page.evaluate(
    ({ url, size }) => (window as FixtureWindow).__drawing?.show(url, size),
    { url: `${OWN}/page.html`, size: input.size },
  );
  return {
    frame: page.frameLocator('iframe[title="drawn"]'),
    draw: (tid, tagName) =>
      page.evaluate(
        async ({ target, behind }) => {
          const drawing = (window as FixtureWindow).__drawing;
          if (drawing === undefined)
            throw new Error("the fixture is not there");
          return drawing.draw(target, behind);
        },
        {
          target: { tid, tagName },
          behind: { backdrop: BACKDROP, colorScheme: "dark" as const },
        },
      ),
  };
}

/** A picture's size, and its colour at each named point, as `#rrggbb`. */
async function read(
  page: Page,
  picture: string | null,
  points: Readonly<Record<string, readonly [number, number]>>,
): Promise<Record<string, unknown>> {
  if (picture === null) throw new Error("no picture was drawn");
  return page.evaluate(
    async ({ source, wanted }) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.drawImage(image, 0, 0);
      const colourAt = ([x, y]: readonly [number, number]): string =>
        `#${Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3))
          .map((part) => part.toString(16).padStart(2, "0"))
          .join("")}`;
      return {
        size: [image.width, image.height],
        ...Object.fromEntries(
          Object.entries(wanted).map(([name, at]) => [name, colourAt(at)]),
        ),
      };
    },
    { source: picture, wanted: points },
  );
}

/** Where in the picture a place of the element is: past the margin, doubled. */
const inPicture = (x: number, y: number): readonly [number, number] => [
  (x + MARGIN) * SCALE,
  (y + MARGIN) * SCALE,
];

const size = (width: number, height: number): readonly [number, number] => [
  width * SCALE,
  height * SCALE,
];

test.beforeEach(async ({ page }) => {
  await page.goto(fixture("element-drawing"));
  await page.waitForFunction(() => "__drawing" in window);
});

// Each thing has its own place on a 600 by 300 card, mostly a 40 by 30 cell.
// Neither the card nor the dark page has a background. One picture is painted
// onto the card by an element far below it.
const CARD = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{color-scheme:dark;background:transparent!important}body{margin:0}
#card{position:absolute;left:40px;top:40px;width:600px;height:300px}
.at{position:absolute;display:block;width:40px;height:30px;margin:0;padding:0;border:0;overflow:hidden;background:#222;font:30px/30px monospace;white-space:pre}
#typed{left:0;top:0;color:#f00}#ticked{left:80px;top:0;appearance:none}#ticked:checked{background:#0f0}
#chosen{left:160px;top:0;color:#0ff;appearance:none}#long{left:240px;top:0;color:#ff0;resize:none}
@property --a{syntax:"<angle>";inherits:false;initial-value:0deg}@keyframes fill{from{--a:0deg}}
#ring{left:320px;top:0;--a:270deg;animation:fill .1s;background:conic-gradient(#0cc var(--a),#ddd 0)}
#hover{left:80px;top:60px}@media (hover:hover){#hover{background:#fa0}}
#link{left:160px;top:60px}a:link{background:#f0f}
#inserted{left:240px;top:60px}#adopted{left:320px;top:60px}
#photo{left:400px;top:60px}#tiled{left:480px;top:60px;background:url(tile.png)}
#over{left:0;top:120px}#over img{position:absolute;inset:0;width:100%;height:100%}#over b{position:relative;color:#af0;font-weight:400}
#plain{left:80px;top:120px}
.blank{position:absolute;left:240px;top:120px;width:40px;height:30px;background:url("")}#named-after{left:160px;top:120px;background:url("after.png")}
#patterned{left:0;top:180px}
#labelled{position:absolute;left:160px;top:180px;height:30px;margin:0;padding:0;border:0;font:30px/30px monospace;background:#a80;color:#a80}
#many{position:absolute;left:320px;top:180px;width:80px;height:60px;margin:0;padding:0;border:0;background:#5c5}
#bracket{left:0;top:240px;background:url("photo (1).png")}
#quote{left:80px;top:240px;background:url("it's.png")}
#escaped{left:160px;top:240px;background:url(shot\\ \\(2\\).png)}
#unchosen{left:480px;top:240px;appearance:none;background:#9cf}
#vector{left:560px;top:240px;background:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='40' height='30'><linearGradient id='a'><stop stop-color='%2397f'/></linearGradient><rect width='40' height='30' fill='url(%23a)'/></svg>")}
#far-off{position:absolute;left:120px;top:500px;width:0;height:0}
#far-off::before{content:"";position:absolute;top:-280px;width:40px;height:30px;background:url(before.png)}
</style></head><body><div id="card" data-tid="card">
<input class="at" id="typed"><input class="at" id="ticked" type="checkbox">
<select class="at" id="chosen"><option>&#160;</option><option>&#9608;&#9608;</option></select>
<textarea class="at" id="long"></textarea>
<div class="at" id="ring"></div><div class="at" id="hover"></div>
<a class="at" id="link" href="https://example.com/"></a>
<div class="at" id="inserted"></div><div class="at" id="adopted"></div>
<img class="at" id="photo" src="photo.png" alt=""><div class="at" id="tiled"></div>
<div class="at" id="over"><img src="under.png" alt=""><b>&#9608;</b></div>
<span class="at" id="plain">&#9608;&#9608;</span><div class="blank"></div><div class="at" id="named-after"></div>
<svg class="at" id="patterned"><pattern id="tiles" width="40" height="30" patternUnits="userSpaceOnUse"><image href="pattern.png" width="40" height="30" preserveAspectRatio="none"/></pattern><rect width="40" height="30" fill="url(#tiles)"/></svg>
<input type="submit" id="labelled"><select id="many" multiple size="3"><option>&#160;</option></select>
<div class="at" id="bracket"></div><div class="at" id="quote"></div><div class="at" id="escaped"></div>
<input class="at" id="unchosen" type="radio" name="choice"><div class="at" id="vector"></div>
</div><div id="far-off"></div><script>
typed.value="\\u2588\\u2588";ticked.checked=true;chosen.selectedIndex=1;long.value="\\u2588\\u2588";
const adopted=new CSSStyleSheet();adopted.replaceSync("#adopted{background:#088}");document.adoptedStyleSheets=[adopted];
const later=document.createElement("style");document.head.append(later);later.sheet.insertRule("#inserted{background:#880}");
</script></body></html>`;

test("an element is drawn with what was typed, chosen and loaded on it", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: CARD,
    kind: "board",
    limit: "unhurried",
    size: { width: 800, height: 500 },
    files: {
      "photo.png": await colourFile(page, "#0a5"),
      "tile.png": await colourFile(page, "#a50"),
      "under.png": await colourFile(page, "#50a"),
      "pattern.png": await colourFile(page, "#a05"),
      "before.png": await colourFile(page, "#05a"),
      "photo%20(1).png": await colourFile(page, "#f08"),
      "it's.png": await colourFile(page, "#8f0"),
      "shot%20(2).png": await colourFile(page, "#48f"),
      "after.png": await colourFile(page, "#d6a"),
    },
  });
  await expect
    .poll(() =>
      frame.locator("#card").evaluate(() => ({
        hovers: matchMedia("(hover:hover)").matches,
        moving: document.getAnimations().length,
      })),
    )
    .toEqual({ hovers: true, moving: 0 });

  const picture = await draw("card", "div");

  expect(
    await read(page, picture, {
      typed: inPicture(8, 15),
      ticked: inPicture(88, 15),
      chosen: inPicture(168, 15),
      textarea: inPicture(248, 15),
      // Three quarters of the ring, as its animation ends, and the rest.
      ringFilled: inPicture(350, 5),
      ringRest: inPicture(330, 5),
      hoverRule: inPicture(88, 75),
      link: inPicture(168, 75),
      insertedRule: inPicture(248, 75),
      adoptedSheet: inPicture(328, 75),
      pictureFile: inPicture(408, 75),
      backgroundFile: inPicture(488, 75),
      textOverPicture: inPicture(8, 135),
      pictureUnderIt: inPicture(36, 135),
      defaultText: inPicture(88, 135),
      patternFile: inPicture(8, 195),
      farBeforeFile: inPicture(88, 195),
      // The button is only as wide as the browser's own label on it.
      submitLabel: inPicture(220, 195),
      // Where a list box keeps its bar, which this page does not show.
      noScrollBar: inPicture(395, 210),
      bracketInName: inPicture(8, 255),
      quoteInName: inPicture(88, 255),
      escapedName: inPicture(168, 255),
      noneChosen: inPicture(488, 255),
      urlInAFile: inPicture(568, 255),
      afterAnEmptyAddress: inPicture(168, 135),
      behindThePage: inPicture(-10, -10),
    }),
  ).toEqual({
    size: size(600 + 2 * MARGIN, 300 + 2 * MARGIN),
    typed: "#ff0000",
    ticked: "#00ff00",
    chosen: "#00ffff",
    textarea: "#ffff00",
    ringFilled: "#00cccc",
    ringRest: "#dddddd",
    hoverRule: "#ffaa00",
    link: "#ff00ff",
    insertedRule: "#888800",
    adoptedSheet: "#008888",
    pictureFile: "#00aa55",
    backgroundFile: "#aa5500",
    textOverPicture: "#aaff00",
    pictureUnderIt: "#5500aa",
    defaultText: "#ffffff",
    patternFile: "#aa0055",
    farBeforeFile: "#0055aa",
    submitLabel: "#aa8800",
    noScrollBar: "#55cc55",
    bracketInName: "#ff0088",
    quoteInName: "#88ff00",
    escapedName: "#4488ff",
    noneChosen: "#99ccff",
    urlInAFile: "#9977ff",
    afterAnEmptyAddress: "#dd66aa",
    behindThePage: "#0a500a",
  });
});

// Each thing stands alone, further from the next than a margin reaches, but
// for the green box, which has a video ten pixels off.
const REFUSALS = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#111}
.item{position:absolute;display:block;width:100px;height:60px;margin:0;padding:0;border:0;overflow:hidden}
</style></head><body>
<video class="item" data-tid="video" style="left:40px;top:40px"></video>
<canvas class="item" data-tid="webgl" width="100" height="60" style="left:220px;top:40px"></canvas>
<img class="item" data-tid="picture" alt="" src="${ELSEWHERE}/picture.png" style="left:400px;top:40px">
<div class="item" data-tid="background" style="left:580px;top:40px;background:url(${ELSEWHERE}/picture.png)"></div>
<div class="item" data-tid="shadow" style="left:40px;top:180px"></div>
<closed-part class="item" data-tid="closed" style="left:220px;top:180px"></closed-part>
<open-part class="item" data-tid="open" style="left:400px;top:180px"></open-part>
<div class="item" data-tid="frame" style="left:580px;top:180px;background:#333"><iframe srcdoc="inside"></iframe></div>
<div class="item" data-tid="popover" popover="manual" style="inset:auto;left:40px;top:320px;background:#333">menu</div>
<div class="item" data-tid="font" style="left:220px;top:320px;font:30px Extra,serif">Extra</div>
<div class="item" data-tid="beside" style="left:400px;top:320px;background:#0f0"></div>
<video class="item" style="left:510px;top:320px"></video>
<div class="item" data-tid="alone" style="left:220px;top:460px;background:#00f"></div>
<div class="item" data-tid="imageSet" style="left:400px;top:460px;background-image:image-set('set.png' 1x)"></div>
<div class="item" data-tid="imageButton" style="left:580px;top:460px;background:#333"><input type="image" src="button.png" alt=""></div>
<div class="item" data-tid="neither" style="left:40px;top:460px;background:#333"><input type="checkbox" id="half"></div>
<script>
half.indeterminate=true;
const gl=document.querySelector("canvas").getContext("webgl");gl.clearColor(1,0,1,1);gl.clear(gl.COLOR_BUFFER_BIT);
document.querySelector("[data-tid=shadow]").attachShadow({mode:"open"}).textContent="in the shadow";
for(const [name,mode] of [["closed-part","closed"],["open-part","open"]])customElements.define(name,class extends HTMLElement{connectedCallback(){this.attachShadow({mode}).textContent="part"}});
document.querySelector("[popover]").showPopover();
new FontFace("Extra","url(extra.woff2)").load().then((face)=>document.fonts.add(face));
</script></body></html>`;

test("what a picture cannot show refuses its own, and leaves the margin out beside it", async ({
  page,
}) => {
  const otherSites = await colourFile(page, "#f00");
  // The page shows the file and cannot read it. The site is named as the only
  // one that may, since Playwright adds a header that lets the page in when a
  // fulfilled answer has none.
  await page.route(`${ELSEWHERE}/**`, (route) =>
    route.fulfill({
      contentType: otherSites.type,
      headers: { "Access-Control-Allow-Origin": ELSEWHERE },
      body: otherSites.body,
    }),
  );
  const { frame, draw } = await openPage(page, {
    html: REFUSALS,
    kind: "board",
    limit: "unhurried",
    size: { width: 800, height: 600 },
    // Each file is used by one thing only, so no other drawing brings it along.
    files: {
      "extra.woff2": figtree(),
      "set.png": await colourFile(page, "#f0f"),
      "button.png": await colourFile(page, "#0ff"),
    },
  });
  await expect
    .poll(() =>
      frame.locator("body").evaluate(() => ({
        font: Array.from(document.fonts).some(
          (face) => face.family === "Extra" && face.status === "loaded",
        ),
        picture: document.querySelector("img")?.naturalWidth,
      })),
    )
    .toEqual({ font: true, picture: 8 });

  const refused: Record<string, string> = {
    video: "video",
    webgl: "canvas",
    picture: "img",
    background: "div",
    shadow: "div",
    closed: "closed-part",
    open: "open-part",
    frame: "div",
    popover: "div",
    font: "div",
    imageSet: "div",
    imageButton: "div",
    neither: "div",
  };
  const drawn: Record<string, boolean> = {};
  for (const [tid, tagName] of Object.entries(refused))
    drawn[tid] = (await draw(tid, tagName)) !== null;
  expect(drawn).toEqual(
    Object.fromEntries(Object.keys(refused).map((tid) => [tid, false])),
  );

  // The video is not in the box, only in the page around it.
  expect(
    await read(page, await draw("beside", "div"), { middle: [100, 60] }),
  ).toEqual({ size: size(100, 60), middle: "#00ff00" });
  // Nothing near this one: the page as a whole does draw.
  expect(
    await read(page, await draw("alone", "div"), {
      middle: inPicture(50, 30),
    }),
  ).toEqual({
    size: size(100 + 2 * MARGIN, 60 + 2 * MARGIN),
    middle: "#0000ff",
  });
});

// Three passages taller than the frame, each with a box of its own colour, and
// a one-pixel line on a box that starts between two pixels.
const PASSAGES = `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0}section{position:relative;height:600px}div{position:absolute;left:40px;top:100px;width:200px;height:60px}
</style></head><body>
<section style="background:#400"><div data-tid="first" style="background:#f00"></div></section>
<section style="background:#040"><div data-tid="second" style="background:#0f0"></div></section>
<section style="background:#004"><div data-tid="third" style="background:#00f"></div></section>
<div data-tid="askew" style="left:400.4px;top:900px;width:100px;height:40px;background:#000"><div style="left:50px;top:0;width:1px;height:40px;background:#fff"></div></div>
</body></html>`;

test("an element of a scrolled page is drawn where it is, sharp, in view or not", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: PASSAGES,
    kind: "page",
    limit: "unhurried",
    size: { width: 800, height: 500 },
    files: {},
  });
  await frame.locator("body").evaluate(() => {
    window.scrollTo(0, 600);
  });

  const points = { box: inPicture(100, 30), around: inPicture(-10, -10) };
  const pictureSize = size(200 + 2 * MARGIN, 60 + 2 * MARGIN);
  // In view, and the two passages out of it on either side.
  expect(await read(page, await draw("second", "div"), points)).toEqual({
    size: pictureSize,
    box: "#00ff00",
    around: "#004400",
  });
  expect(await read(page, await draw("first", "div"), points)).toEqual({
    size: pictureSize,
    box: "#ff0000",
    around: "#440000",
  });
  expect(await read(page, await draw("third", "div"), points)).toEqual({
    size: pictureSize,
    box: "#0000ff",
    around: "#000044",
  });
  // Every pixel across the line is the line's colour or the one behind it.
  const acrossTheLine = await read(
    page,
    await draw("askew", "div"),
    Object.fromEntries(
      Array.from({ length: 14 }, (_, column) => [
        `column${String(column)}`,
        [134 + column, 80] as const,
      ]),
    ),
  );
  expect(
    new Set(
      Object.values(acrossTheLine).filter((value) => typeof value === "string"),
    ),
  ).toEqual(new Set(["#000000", "#ffffff"]));
});

// A font whose made-up heights round one way on this screen and another in an
// image: each of its lines is 17 pixels on the page and 16 in a picture.
const DRIFTING = `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:Uneven;src:url(figtree.woff2);ascent-override:76.875%;descent-override:26.875%;line-gap-override:0%}
body{margin:0;padding:40px;background:#111;color:#ccc;font:16px Uneven}
.box{width:200px;height:40px;background:#f00}#after{height:600px;background:#0f0}
</style></head><body><div class="box" data-tid="top"></div>${"<div>One line of the page</div>".repeat(200)}<div class="box" data-tid="far"></div><div id="after"></div></body></html>`;

test("an element that would come out elsewhere in the picture gets none", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: DRIFTING,
    kind: "board",
    limit: "unhurried",
    size: { width: 800, height: 500 },
    files: { "figtree.woff2": figtree() },
  });
  await expect
    .poll(() =>
      frame.locator('[data-tid="far"]').evaluate((box) => {
        box.scrollIntoView();
        return {
          line: box.previousElementSibling?.getBoundingClientRect().height,
          fontLoaded: document.fonts.check("16px Uneven"),
        };
      }),
    )
    .toEqual({ line: 17, fontLoaded: true });

  // With no lines above it, the box at the top is where the page has it in the
  // image as well. Under 200 of them the other comes out 200 pixels away, and
  // its picture would be of the green that follows it.
  expect(
    await read(page, await draw("top", "div"), { middle: inPicture(100, 20) }),
  ).toMatchObject({ middle: "#ff0000" });
  expect(await draw("far", "div")).toBeNull();
});

// What follows stands alone on a page, since most of it refuses the whole page.
const BOX = "width:80px;height:80px;background:red";
const SHAPES =
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><filter id="f"><feFlood flood-color="lime"/></filter><clipPath id="c"><rect width="30" height="80"/></clipPath><linearGradient id="g"><stop stop-color="lime"/></linearGradient><marker id="k" markerWidth="6" markerHeight="6" refX="3" refY="3"><circle cx="3" cy="3" r="3" fill="lime"/></marker></svg>';
const SPIN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="red"><animate attributeName="width" from="0" to="80" dur="3s"/></rect></svg>';
/** A GIF of one red pixel, shown so many times over. */
const gif = (frames: number): Buffer =>
  Buffer.from(
    `47494638396101000100800000ff00000000ff${"21f904000a0000002c0000000001000100000202440100".repeat(frames)}3b`,
    "hex",
  );
/**
 * A GIF that shows a red pixel, then a blue one, and stays on the blue: its
 * second frame has no control block of its own.
 */
const ONCE_GIF = Buffer.from(
  "47494638396101000100800000ff00000000ff21f904000a0000002c00000000010001000002024401002c000000000100010000" +
    "02024c01003b",
  "hex",
);
/** Two frames of 8 by 8, as WebP and as PNG. */
const MOVING_WEBP =
  "UklGRoQAAABXRUJQVlA4WAoAAAACAAAABwAABwAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAcAAAcAAMgAAABWUDhMDwAAAC8HwAEABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAcAAAcAAMgAAABWUDhMDwAAAC8HwAEABxDR//4HIqL/AQA=";
const MOVING_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAACXBIWXMAAAABAAAAAQBPJcTWAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAAIAAAACAAAAAAAAAAAAAEABQAA+RL9XwAAAERJREFUeJydjsEJwDAMA+8gg2W0dLN2MgX7UfrJp/eQZITAAgHTat48aGKExNJOVZjU8UEdHPhRBHhcZVPC5Ko/7+NiAzXAGBuyiIaZAAAAGmZjVEwAAAABAAAACAAAAAIAAAAAAAAABgABAAUAAGa+X6cAAAApZmRBVAAAAAJ4nGP8b8zAcIDBl4dhC0Mxw9keBgeGzV8YfBh6WRhwAAAaLgeRnrsZwQAAAABJRU5ErkJggg==";

/** Two frames as AVIF, and one. */
const MOVING_AVIF =
  "AAAALGZ0eXBhdmlzAAAAAGF2aXNhdmlmbXNmMWlzbzhtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAA/YAAAAlAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAABAAAAAQAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAALJbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAlV0cmFrAAAAaHRraGQBAAADAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAf/////////8AAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAABAAAAAAAAkZWR0cwAAABxlbHN0AAAAAQAAAAEAAAPoAAAAAAABAAAAAAHBbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAQABVxAAAAAAAL2hkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAABQaWN0dXJlSGFuZGxlcgAAAAFqbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAABKnN0YmwAAACcc3RzZAAAAAAAAAABAAAAjGF2MDEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAQABAAEgAAABIAAAAAAAAAAEWTGF2YzYzLjEuMTAxIGxpYnN2dGF2MQAAAAAAAAAAAAAY//8AAAAMYXYxQ4EADAAAAAAKZmllbAEAAAAAEHBhc3AAAAABAAAAAQAAABBjY3N0AAAAAHwAAAAAAAAYc3R0cwAAAAAAAAABAAAAAgAAIAAAAAAUc3RzcwAAAAAAAAABAAAAAQAAAA5zZHRwAAAAACAYAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAACAAAAAQAAABxzdHN6AAAAAAAAAAAAAAACAAAAJQAAABsAAAAUc3RjbwAAAAAAAAABAAAD9gAAAEhtZGF0CgsCAAAFVX/8avmAQDIWEACwggUUIIEAAAgAlc6bFdsbFhdjfTIZMAIAAAAAOxgAAAIAAAAAH1HtGsrIwsI3eA==";
const STILL_AVIF =
  "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAlAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAABAAAAAQAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAtbWRhdAoLAgAABVV//Gr5gEAyFhAAugIIIEEBAAAIAJXR4n6sTwStpHA=";

/**
 * A page whose one element, 200 by 120, holds the HTML, with room around it for
 * the margin of its picture.
 */
const alone = (html: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body><div data-tid="t" style="margin:40px;width:200px;height:120px">${html}</div><script>CSS.paintWorklet?.addModule(URL.createObjectURL(new Blob(["registerPaint('dots',class{paint(c){c.fillRect(0,0,9,9)}})"],{type:"text/javascript"})))</script></body></html>`;
/** Styles the element that is asked for itself. */
const styled = (css: string): string =>
  `<script>document.querySelector("[data-tid]").style.cssText+=";${css}"</script>`;

/** Five pictures, each light enough for a drawing. */
const HALF_MEGABYTES = ["a", "b", "c", "d", "e"].map(
  (name) => `500k-${name}.png`,
);
/** Adds a style of so many characters, which nothing needs. */
const longStyle = (characters: number): string =>
  `<script>const long=document.createElement("style");long.textContent="/*"+"a".repeat(${String(characters)})+"*/";document.head.append(long)</script>`;

// What is only just too much is written out, not worked out from the limit, so
// that a limit raised turns those rows red.
/** A photo whose address alone is just too much. */
const HEAVY_ADDRESS = `data:image/png;base64,${photo(1_150_000).toString("base64")}`;
/** The text of a rule that is just too long, as a script writes it. */
const LONG_RULE = `'x{--a:"'+"a".repeat(1_520_000)+'"}'`;

/** A canvas of noise, which a picture file cannot make small. */
const noise = (width: number, height: number): string =>
  `<canvas id="k" width="${String(width)}" height="${String(height)}" style="width:200px;height:120px"></canvas><script>const c=k.getContext("2d"),noise=c.createImageData(${String(width)},${String(height)});for(let i=0;i<noise.data.length;i++)noise.data[i]=i%4===3?255:Math.random()*256;c.putImageData(noise,0,0)</script>`;
/**
 * A shorthand of a variable beside one of its longhands: once a script has
 * touched the sheet or the attribute, what it says cannot be read back whole.
 */
const VARIABLE_SHORTHAND = "--x:red;background:var(--x);background-size:10px";
/** Marks a word, as a search in the page does, under this name. */
const marked = (name: string): string =>
  `<p id="p">marked</p><script>const word=new Range();word.selectNodeContents(p);CSS.highlights.set("${name}",new Highlight(word))</script>`;

/** Every file those pages name, but for one that is not there. */
async function namedFiles(page: Page): Promise<Record<string, Served>> {
  const webp = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    canvas.getContext("2d")?.fillRect(0, 0, 8, 8);
    return canvas.toDataURL("image/webp").split(",")[1];
  });
  const png = await colourFile(page, "#0a5");
  const svg = (body: string): Served => ({ type: "image/svg+xml", body });
  return {
    "ref.svg": svg(SHAPES),
    "spin.svg": svg(SPIN),
    "still.svg": svg(SPIN.replace(/<animate[^>]*>/, "")),
    "anim.gif": { type: "image/gif", body: gif(2) },
    "still.gif": { type: "image/gif", body: gif(1) },
    "once.gif": { type: "image/gif", body: ONCE_GIF },
    "anim.avif": {
      type: "image/avif",
      body: Buffer.from(MOVING_AVIF, "base64"),
    },
    "still.avif": {
      type: "image/avif",
      body: Buffer.from(STILL_AVIF, "base64"),
    },
    "anim.webp": {
      type: "image/webp",
      body: Buffer.from(MOVING_WEBP, "base64"),
    },
    "still.webp": { type: "image/webp", body: Buffer.from(webp, "base64") },
    "anim.png": { type: "image/png", body: Buffer.from(MOVING_PNG, "base64") },
    "still.png": png,
    "half.png": png,
    "700k.png": { type: "image/png", body: photo(700_000) },
    "1000k.png": { type: "image/png", body: photo(1_000_000) },
    "800k.png": { type: "image/png", body: photo(800_000) },
    "1600k.png": { type: "image/png", body: photo(1_600_000) },
    "linked.css": { type: "text/css", body: "" },
    // 1.2 MB of text, which an imported sheet writes a third longer. A comment
    // would not be written.
    "long.css": {
      type: "text/css",
      body: `x{--a:"${"a".repeat(1_200_000)}"}`,
    },
    ...Object.fromEntries(
      HALF_MEGABYTES.map((name) => [
        name,
        { type: "image/png", body: photo(500_000) },
      ]),
    ),
    "my%20paint(1).png": png,
    "broken.png": { type: "image/png", body: "not a picture" },
  };
}

const REFUSED_ALONE: Record<string, string> = {
  "a clip of a file": `<div style="${BOX};clip-path:url(ref.svg#c)"></div>`,
  "a clip of a file, in a sheet": `<style>.c{clip-path:url("ref.svg#c")}</style><div class="c" style="${BOX}"></div>`,
  "a fill of a file": `<svg width="80" height="80"><rect width="80" height="80" style="fill:url(ref.svg#g)"/></svg>`,
  "a fill of a file, by attribute": `<svg width="80" height="80"><rect width="80" height="80" fill="url(ref.svg#g)"/></svg>`,
  "a stroke of a file": `<svg width="80" height="80"><path d="M0 40H80" stroke-width="20" stroke="url('ref.svg#g')"/></svg>`,
  "a marker of a file": `<svg width="80" height="80"><path d="M10 40H60" stroke="red" style="marker-end:url(ref.svg#k)"/></svg>`,
  "paint()": `<div style="${BOX};background-image:paint(dots)"></div>`,
  "a moving GIF": `<img src="anim.gif">`,
  "a moving GIF behind": `<div style="${BOX};background:url(anim.gif)"></div>`,
  "a moving GIF held in a style": `<div style="${BOX};background:url(data:image/gif;base64,${gif(2).toString("base64")})"></div>`,
  "a GIF that moved once": `<img src="once.gif">`,
  // Only reading all of a GIF would tell that it does not move.
  "a still GIF": `<img src="still.gif">`,
  "a moving AVIF": `<img src="anim.avif">`,
  "a moving WebP": `<img src="anim.webp">`,
  "a moving PNG": `<img src="anim.png">`,
  "a moving SVG file": `<img src="spin.svg">`,
  "a scrolled list of loose text": `<div class="l" style="height:60px;overflow:auto">a<br>b<br><b>c</b><br>d<br>e<br>f<br>g</div>`,
  "a scrolled pre": `<pre class="l" style="height:60px;overflow:auto;margin:0">a\nb\nc\nd\ne\nf\ng</pre>`,
  "a scrolled list": `<div class="l" style="height:60px;overflow:auto"><p>a<p>b<p>c<p>d</div>`,
  "a running animation": `<style>@keyframes g{to{rotate:360deg}}.g{animation:g 5s infinite}</style><div class="g" style="${BOX}"></div>`,
  "an ended animation that holds": `<style>@keyframes g{to{opacity:.3}}.g{animation:g 10ms both}</style><div class="g" style="${BOX}"></div>`,
  SMIL: SPIN,
  "what the address points to": `<style>#x:target{background:gold}</style><p id="x">x</p><script>location.hash="x"</script>`,
  "a picture on a first letter": `<style>p::first-letter{background:url(still.png)}</style><p>x</p>`,
  "a blank single select": `<select id="s"><option>one<option>two</select><script>s.selectedIndex=-1</script>`,
  "a number typed wrong": `<input type="number">`,
  "a field a script found wrong": `<input id="v" value="a"><script>v.setCustomValidity("no")</script>`,
  "a canvas that does not fill its box": `<canvas id="k" width="80" height="40" style="width:80px;height:80px;object-fit:contain"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "an element of 1,000px in a view of 420px": styled("height:1000px"),
  "an element partly to the side": styled("margin-left:500px"),
  "a number an ended animation holds": `<style>@property --n{syntax:"<integer>";inherits:false;initial-value:0}@keyframes up{to{--n:248}}#n{animation:up .1s both;counter-reset:n var(--n)}#n::after{content:counter(n) " orders"}</style><h2><span id="n"></span></h2>`,
  "rows that came in, then scrolled": `<style>@keyframes in{from{translate:0 9px}to{translate:0 0}}.l p{animation:in .1s both}</style><div class="l" style="height:60px;overflow:auto"><p>a<p>b<p>c<p>d</div>`,
  "glass over stripes": `<div style="height:100%;background:repeating-linear-gradient(90deg,#000 0 4px,#fff 4px 8px)"><div style="width:100px;height:60px;backdrop-filter:blur(4px)"></div></div>`,
  "a picture that is not there": `<img src="none.png">`,
  "a picture that cannot be shown": `<img src="broken.png">`,
  "five photos of 0.5 MB": HALF_MEGABYTES.map(
    (name) => `<img src="${name}">`,
  ).join(""),
  "a photo of 0.7 MB shown four times": `<img src="700k.png">`.repeat(4),
  // Said for its length alone: nothing of it is needed in the picture.
  "a photo of 1.6 MB": `<img src="1600k.png">`,
  "a style of 1.52 million characters": longStyle(1_520_000),
  "text of 1.52 million characters": `<p hidden></p><script>document.querySelector("p").textContent="a".repeat(1_520_000)</script>`,
  // Chinese characters, of three bytes each: few characters, and 1.56 MB.
  "text of 0.52 million Chinese characters": `<p hidden></p><script>document.querySelector("p").textContent=String.fromCharCode(0x6f22).repeat(520_000)</script>`,
  "0.8 MB of text and a photo of 0.8 MB": `${longStyle(800_000)}<img src="800k.png">`,
  "a heavy photo in the address of a srcset": `<img srcset="${HEAVY_ADDRESS}">`,
  "a heavy photo in the address of a picture's source": `<picture><source srcset="${HEAVY_ADDRESS}"><img></picture>`,
  "a long rule that a script put in a style": `<style id="s"></style><script>s.sheet.insertRule(${LONG_RULE})</script>`,
  "a long rule in an adopted sheet": `<script>const sheet=new CSSStyleSheet();sheet.replaceSync(${LONG_RULE});document.adoptedStyleSheets=[sheet]</script>`,
  "a canvas whose picture is 3 MB": noise(1000, 800),
  // The background is written a second time, with the canvas.
  "a canvas over a background that, with its picture, is too much": `<style>canvas{background-image:url(data:image/png;base64,${photo(525_000).toString("base64")})}</style>${noise(400, 320)}`,
  "a long rule that a script put in a linked sheet": `<link rel="stylesheet" crossorigin href="linked.css">`,
  "a photo of 1 MB named twelve times": `<style>${"div div{background:url(1000k.png)}".repeat(12)}</style><div style="height:40px"></div>`,
  "an imported sheet of 1.2 MB of text": `<style>@import url(long.css);</style>`,
  "a picture of 0.3 MB that 200 elements show": `<style>i{display:inline-block;width:5px;height:5px;background:url(data:image/png;base64,${photo(300_000).toString("base64")})}</style>${"<i></i>".repeat(200)}`,
  "a shorthand of a variable, in a style a script added to": `<style id="s">.v{${VARIABLE_SHORTHAND}}</style><div class="v" style="height:40px"></div><script>s.sheet.insertRule("x{}")</script>`,
  "a shorthand of a variable, in an adopted sheet": `<div class="v" style="height:40px"></div><script>const sheet=new CSSStyleSheet();sheet.replaceSync(".v{${VARIABLE_SHORTHAND}}");document.adoptedStyleSheets=[sheet]</script>`,
  "a shorthand of a variable, in a style attribute a script changed": `<div id="v" style="height:40px;--x:red;background:var(--x)"></div><script>v.style.backgroundSize="10px"</script>`,
  "a text that a script marked": marked("mine"),
};

const DRAWN_ALONE: Record<string, string> = {
  "the shape of a picture": `<div style="width:140px"><img src="still.png" style="float:left;width:60px;shape-outside:url(half.png)">words around it that go on</div>`,
  "a clip of its own": `<svg width="0" height="0"><clipPath id="own"><rect width="30" height="80"/></clipPath></svg><div style="${BOX};clip-path:url(#own)"></div>`,
  "a still AVIF": `<img src="still.avif">`,
  "a still WebP": `<img src="still.webp">`,
  "a still PNG": `<img src="still.png">`,
  "a still SVG file": `<img src="still.svg">`,
  "a list not scrolled, of loose text": `<div style="height:60px;overflow:auto">a<br>b<br>c<br>d<br>e</div>`,
  "a select with a choice": `<select><option>one<option selected>two</select>`,
  "a list box with none chosen": `<select multiple size="3"><option>one<option>two</select>`,
  "a grid as the root": `<style>html{display:grid;place-items:center;height:100%}</style>x`,
  "an ended animation that lets go": `<style>@keyframes g{to{opacity:.3}}.g{animation:g 10ms}</style><div class="g" style="${BOX}"></div>`,
  "an element below the view": `${styled("margin-top:700px")}x`,
  "a canvas a script drew": `<canvas id="k" width="80" height="40"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "a file called paint(1)": `<div style="${BOX};background:url('my paint(1).png')"></div>`,
  "a photo of 1 MB": `<img src="1000k.png">`,
  // Counted once, with the text it is in.
  "a photo of 0.9 MB in the page's own text": `<img src="data:image/png;base64,${photo(900_000).toString("base64")}">`,
  "a text that the app marked": marked("traycer-find-match"),
  "a font named for old browsers": `<style>@font-face{font-family:q;src:url("nope.eot?#iefix")}</style><div style="${BOX}">x</div>`,
  "an outline away from its box": styled(
    "outline:3px dashed red;outline-offset:5px",
  ),
};

/**
 * Scrolls the page's list once the page is up: a script that does it while the
 * page is still being read is now and then left with a list that did not move.
 */
async function scrollTheList(frame: FrameLocator): Promise<void> {
  const top = await frame.locator(".l").evaluate((list) => {
    list.scrollTop = 30;
    return list.scrollTop;
  });
  expect(top).toBe(30);
}

/** Waits until every animation of the page has ended and holds its last value. */
async function haveEnded(frame: FrameLocator): Promise<void> {
  await expect
    .poll(() =>
      frame
        .locator("body")
        .evaluate(() =>
          document
            .getAnimations()
            .every((animation) => animation.playState === "finished"),
        ),
    )
    .toBe(true);
}

/** What a page's markup cannot bring about, done or waited for. */
const BEFORE_ASKING: Partial<
  Record<string, (frame: FrameLocator) => Promise<void>>
> = {
  "a scrolled list of loose text": scrollTheList,
  "a scrolled pre": scrollTheList,
  "a long rule that a script put in a linked sheet": (frame) =>
    frame.locator("link").evaluate((link: HTMLLinkElement) => {
      link.sheet?.insertRule('x{--a:"' + "a".repeat(1_520_000) + '"}');
    }),
  "a scrolled list": scrollTheList,
  "a number typed wrong": (frame) =>
    frame.locator("input").pressSequentially("e"),
  "an ended animation that holds": haveEnded,
  "a number an ended animation holds": haveEnded,
  "rows that came in, then scrolled": async (frame) => {
    await haveEnded(frame);
    await scrollTheList(frame);
  },
  "an ended animation that lets go": (frame) =>
    expect
      .poll(() =>
        frame.locator("body").evaluate(() => document.getAnimations().length),
      )
      .toBe(0),
};

/**
 * What each page gives for its element: its picture with the page around it, a
 * smaller one, which is what is left where that could not be drawn, or none.
 */
type Answer = "drawn" | "drawn without its surroundings" | "refused";

async function askEach(
  page: Page,
  kinds: Readonly<Record<string, string>>,
): Promise<Record<string, Answer>> {
  const files = await namedFiles(page);
  const whole = size(200 + 2 * MARGIN, 120 + 2 * MARGIN);
  const answers: Record<string, Answer> = {};
  for (const [name, html] of Object.entries(kinds)) {
    const { frame, draw } = await openPage(page, {
      html: alone(html),
      kind: "board",
      limit: "unhurried",
      size: { width: 600, height: 420 },
      files,
    });
    await BEFORE_ASKING[name]?.(frame);
    const picture = await draw("t", "div");
    if (picture === null) {
      answers[name] = "refused";
      continue;
    }
    const { size: drawn } = await read(page, picture, {});
    answers[name] =
      String(drawn) === String(whole)
        ? "drawn"
        : "drawn without its surroundings";
  }
  return answers;
}

const all = (
  kinds: Readonly<Record<string, string>>,
  answer: Answer,
): Record<string, Answer> =>
  Object.fromEntries(Object.keys(kinds).map((name) => [name, answer]));

test("a page with any of these gets no picture", async ({ page }) => {
  expect(await askEach(page, REFUSED_ALONE)).toEqual(
    all(REFUSED_ALONE, "refused"),
  );
});

test("a page with any of these, near to those as they are, is drawn", async ({
  page,
}) => {
  expect(await askEach(page, DRAWN_ALONE)).toEqual(all(DRAWN_ALONE, "drawn"));
});

test("a list with a moved child is drawn with it in place, and refused once scrolled", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: alone(
      `<div id="list" style="height:120px;overflow:auto"><div style="translate:70px 0;width:40px;height:20px;background:#f00"></div><div style="height:200px"></div></div>`,
    ),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });

  // The theme's page colour is where the child would be, unmoved.
  expect(
    await read(page, await draw("t", "div"), {
      moved: inPicture(90, 10),
      unmoved: inPicture(20, 10),
    }),
  ).toMatchObject({ moved: "#ff0000", unmoved: "#282828" });

  const top = await frame.locator("#list").evaluate((list) => {
    list.scrollTop = 5;
    return list.scrollTop;
  });
  expect(top).toBe(5);
  expect(await draw("t", "div")).toBeNull();
});

test("a file that never comes ends the drawing at the page's limit, and its request with it", async ({
  page,
}) => {
  const abandoned: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().endsWith("/stall.png"))
      abandoned.push(request.resourceType());
  });
  const { frame, draw } = await openPage(page, {
    html: alone(""),
    kind: "board",
    limit: "app",
    size: { width: 600, height: 420 },
    files: {},
  });
  // Never answered.
  await page.route(`${OWN}/stall.png`, () => undefined);
  // What the page gives a drawing.
  await frame.locator("body").evaluate(() => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    Reflect.set(AbortSignal, "timeout", (ms: number) => {
      document.body.dataset.limit = String(ms);
      return timeout(ms);
    });
  });
  await frame.locator('[data-tid="t"]').evaluate((element) => {
    element.style.backgroundImage = "url(stall.png)";
  });

  let answer: string | null | undefined;
  void draw("t", "div").then((picture) => {
    answer = picture;
  });

  await expect.poll(() => answer).toBeNull();
  await expect(frame.locator("body")).toHaveAttribute("data-limit", "500");
  // The drawing's own request: the page's own, for its background, goes on.
  await expect.poll(() => abandoned).toContain("fetch");
});

/**
 * Makes the board's page an engine of some versions ago: it does not know the
 * backdrop filter and the mask by their names of today, only by WebKit's, and
 * its `checkVisibility` knows only the older names of what it is asked.
 */
const OLDER_ENGINE = `<script>
const unknown = ["backdrop-filter", "mask-image"];
const computed = getComputedStyle;
window.getComputedStyle = (node, pseudo) =>
  new Proxy(computed(node, pseudo), {
    get: (style, name) => {
      if (name === "backdropFilter" || name === "maskImage") return undefined;
      if (name === "getPropertyValue")
        return (property) =>
          unknown.includes(property)
            ? ""
            : style.getPropertyValue(property.replace("-webkit-backdrop", "backdrop"));
      const value = Reflect.get(style, name);
      return typeof value === "function" ? value.bind(style) : value;
    },
  });
const visible = Element.prototype.checkVisibility;
Element.prototype.checkVisibility = function ({ opacityProperty, visibilityProperty, ...known }) {
  return visible.call(this, known);
};
</script>`;

test("an engine of some versions ago is asked by the names it knows", async ({
  page,
}) => {
  const drawOlder = async (html: string): Promise<string | null> => {
    const { draw } = await openPage(page, {
      html: alone(`${OLDER_ENGINE}${html}`),
      kind: "board",
      limit: "unhurried",
      size: { width: 600, height: 420 },
      // Shows the left half of what it masks.
      files: {
        "half.svg": {
          type: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="100" height="120"/></svg>',
        },
      },
    });
    return draw("t", "div");
  };

  // Neither frame is seen, so neither is something a copy cannot show.
  const plain = await drawOlder(
    `<div style="height:120px;background:#f00;-webkit-mask-image:url(half.svg)"><iframe style="width:40px;height:30px;visibility:hidden"></iframe><iframe style="width:40px;height:30px;opacity:0"></iframe></div>`,
  );
  expect(
    await read(page, plain, {
      shown: inPicture(50, 60),
      masked: inPicture(150, 60),
    }),
  ).toEqual({
    size: size(200 + 2 * MARGIN, 120 + 2 * MARGIN),
    shown: "#ff0000",
    masked: "#282828",
  });

  expect(
    await drawOlder(`<div style="${BOX};backdrop-filter:blur(4px)"></div>`),
  ).toBeNull();
});

test("a heavy photo outside the picture is neither weighed nor asked for", async ({
  page,
}) => {
  const askedAs: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/below.png"))
      askedAs.push(request.resourceType());
  });
  const { frame, draw } = await openPage(page, {
    html: `<!doctype html><html><head><meta charset="utf-8"></head><body><div data-tid="t" style="margin:40px;width:200px;height:60px;background:#0f0"></div><img src="below.png" style="position:absolute;top:300px"></body></html>`,
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: { "below.png": { type: "image/png", body: photo(3_000_000) } },
  });
  await expect
    .poll(() =>
      frame
        .locator("img")
        .evaluate(
          (image: HTMLImageElement) => image.complete && image.naturalWidth,
        ),
    )
    .toBe(1);

  expect(await read(page, await draw("t", "div"), {})).toEqual({
    size: size(200 + 2 * MARGIN, 60 + 2 * MARGIN),
  });
  // The page's own request, and none by the drawing.
  expect(askedAs).toEqual(["image"]);
});

test("a picture that many elements show from one style is read once", async ({
  page,
}) => {
  const address = `data:image/png;base64,${photo(500_000).toString("base64")}`;
  // One rule holds the address. Some show the picture alone, some under another
  // image, so their styles differ.
  const { frame, draw } = await openPage(page, {
    html: alone(`<script>
const fetched = window.fetch.bind(window);
window.fetch = (address, options) => {
  if (String(address).startsWith("data:"))
    document.body.dataset.reads = String(Number(document.body.dataset.reads ?? 0) + 1);
  return fetched(address, options);
};
</script><style>i{display:inline-block;width:9px;height:9px;--photo:url(${address});background-image:var(--photo)}
.under{background-image:linear-gradient(transparent,transparent),var(--photo)}</style>${"<i></i>".repeat(8)}${'<i class="under"></i>'.repeat(4)}`),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });

  expect(await read(page, await draw("t", "div"), {})).toEqual({
    size: size(200 + 2 * MARGIN, 120 + 2 * MARGIN),
  });
  // At the one attempt that drew it.
  await expect(frame.locator("body")).toHaveAttribute("data-reads", "1");
});

interface BoardWindow extends Window {
  /** The signal of each request the board answers itself. */
  asked?: readonly AbortSignal[];
}

/**
 * How the board answers a request for a file: what the answer says of it, and
 * how much of it comes, in parts of 100 kB, before it stays open. One that is
 * "never" answered stays so, and one that "fails" does so once a part of
 * another has come.
 */
type BoardFile =
  | {
      readonly headers: Readonly<Record<string, string>>;
      readonly comes: number;
    }
  | "never"
  | "fails";

/**
 * A page with an element for each of these files, which the board answers
 * itself. The body's `data-given` says how much each answer with a body gave.
 */
const boardFiles = (
  files: Readonly<Record<string, BoardFile>>,
): string => `<script>
const files = ${JSON.stringify(files)};
const given = [];
const asked = [];
window.asked = asked;
const tell = () => (document.body.dataset.given = given.join());
const failing = [];
const fetched = window.fetch.bind(window);
window.fetch = (address, options) => {
  const file = files[String(address).split("/").pop()];
  if (file === undefined) return fetched(address, options);
  asked.push(options.signal);
  if (file === "never") return new Promise(() => {});
  if (file === "fails") return new Promise((_, fail) => failing.push(fail));
  const answer = given.push(0) - 1;
  tell();
  const body = new ReadableStream({
    async pull(controller) {
      if (given[answer] >= file.comes) await new Promise(() => {});
      await new Promise((resolve) => setTimeout(resolve));
      given[answer] += 100_000;
      tell();
      controller.enqueue(new Uint8Array(100_000));
      for (const fail of failing.splice(0)) fail(new TypeError("the connection is lost"));
    },
  });
  return Promise.resolve(new Response(body, { headers: file.headers }));
};
</script>${Object.keys(files)
  .map(
    (name) => `<div style="height:40px;background-image:url(${name})"></div>`,
  )
  .join("")}`;

/**
 * The drawing of a page with such files, what was given, and which of its
 * requests were ended. Two files are asked for at each of the two tries.
 */
async function drawFromBoard(
  page: Page,
  files: Readonly<Record<string, BoardFile>>,
): Promise<{
  readonly picture: string | null;
  readonly given: number[];
  readonly ended: boolean[];
}> {
  const { frame, draw } = await openPage(page, {
    html: alone(boardFiles(files)),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });
  const picture = await draw("t", "div");
  const given = await frame.locator("body").getAttribute("data-given");
  const ended = await frame
    .locator("body")
    .evaluate(() =>
      ((window as BoardWindow).asked ?? []).map((signal) => signal.aborted),
    );
  return { picture, given: (given ?? "").split(",").map(Number), ended };
}

// A browser opens few connections to a server, so one left open keeps the next
// try waiting.
const ALL_ENDED = [true, true, true, true];

test("a file that says it is too large is refused without waiting for it", async ({
  page,
}) => {
  const { picture, given, ended } = await drawFromBoard(page, {
    "large.png": { headers: { "Content-Length": "3000000" }, comes: 0 },
    "waiting.png": "never",
  });

  expect(picture).toBeNull();
  // It was asked for, and nothing of it ever came.
  expect(new Set(given)).toEqual(new Set([0]));
  expect(ended).toEqual(ALL_ENDED);
});

test("a file of no said size is read no further than a picture may weigh", async ({
  page,
}) => {
  const { picture, given } = await drawFromBoard(page, {
    "endless.png": { headers: {}, comes: 10_000_000 },
    "waiting.png": "never",
  });

  expect(picture).toBeNull();
  const { mostBytes } = CANVAS_PICTURE;
  expect(Math.max(...given)).toBeGreaterThan(mostBytes - 100_000);
  // A few parts are read ahead of the one that is weighed.
  expect(Math.max(...given)).toBeLessThan(mostBytes + 500_000);
});

test("files that are each light enough are refused for what they weigh together, as they come", async ({
  page,
}) => {
  const open = { headers: {}, comes: 800_000 };

  const { picture, ended } = await drawFromBoard(page, {
    "one.png": open,
    "other.png": open,
  });

  expect(picture).toBeNull();
  expect(ended).toEqual(ALL_ENDED);
});

test("files that are each light enough are refused for what they say together, before they come", async ({
  page,
}) => {
  const announced = { headers: { "Content-Length": "800000" }, comes: 0 };

  const { picture, given, ended } = await drawFromBoard(page, {
    "one.png": announced,
    "other.png": announced,
  });

  expect(picture).toBeNull();
  expect(new Set(given)).toEqual(new Set([0]));
  expect(ended).toEqual(ALL_ENDED);
});

test("a size said twice counts as none, and the files are weighed as they come", async ({
  page,
}) => {
  const twice = {
    headers: { "Content-Length": "800000, 800000" },
    comes: 800_000,
  };

  const { picture, given, ended } = await drawFromBoard(page, {
    "one.png": twice,
    "other.png": twice,
  });

  expect(picture).toBeNull();
  // Read like a file of no said size, not refused for what its answer says.
  expect(Math.max(...given)).toBe(800_000);
  expect(ended).toEqual(ALL_ENDED);
});

test("a file that fails ends the request of one that is still coming", async ({
  page,
}) => {
  const { picture, given, ended } = await drawFromBoard(page, {
    "lost.png": "fails",
    "coming.png": { headers: {}, comes: 100_000 },
  });

  expect(picture).toBeNull();
  // Part of it had come at each try.
  expect(given).toEqual([100_000, 100_000]);
  expect(ended).toEqual(ALL_ENDED);
});

/** A board whose one element holds the HTML, with all the time it takes. */
const openAlone = (
  page: Page,
  html: string,
  files: Readonly<Record<string, Served>>,
): Promise<OpenPage> =>
  openPage(page, {
    html: alone(html),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files,
  });

const sheet = (body: string): Served => ({ type: "text/css", body });

/** The colours across the middle of three rows, 40px each, from the top. */
const rows = async (
  page: Page,
  picture: string | null,
): Promise<readonly unknown[]> => {
  const { first, second, third } = await read(page, picture, {
    first: inPicture(100, 20),
    second: inPicture(100, 60),
    third: inPicture(100, 100),
  });
  return [first, second, third];
};

/** What the theme paints behind a row with nothing on it. */
const BARE = "#282828";

test("a linked sheet is drawn with what a script has put in it, taken out and changed", async ({
  page,
}) => {
  const { frame, draw } = await openAlone(
    page,
    `<link rel="stylesheet" crossorigin href="linked.css"><div class="put"></div><div class="taken"></div><div class="changed"></div>`,
    {
      "linked.css": sheet(
        "div div{height:40px}div .taken{background:#f00}div .changed{background:#00f}",
      ),
      "tile.png": await colourFile(page, "#0a5"),
    },
  );
  await frame.locator("link").evaluate((link: HTMLLinkElement) => {
    const linked = link.sheet;
    if (linked === null) throw new Error("the sheet did not load");
    linked.insertRule(".put{background:url(tile.png)}", linked.cssRules.length);
    linked.deleteRule(1);
    const changed = linked.cssRules[1];
    if (changed instanceof CSSStyleRule) changed.style.background = "#ff0";
  });

  expect(await rows(page, await draw("t", "div"))).toEqual([
    "#00aa55",
    BARE,
    "#ffff00",
  ]);
});

test("an imported sheet is drawn with what a script has changed in it", async ({
  page,
}) => {
  // The page may read the rules of an import from a blob address of its own.
  const { frame, draw } = await openAlone(
    page,
    `<style id="i"></style><script>i.textContent='@import url("'+URL.createObjectURL(new Blob(["div div{height:40px;background:#f00}"],{type:"text/css"}))+'");'</script><div></div>`,
    {},
  );
  const importer = frame.locator("#i");
  await expect
    .poll(() =>
      importer.evaluate((style: HTMLStyleElement) => {
        const rule = style.sheet?.cssRules[0];
        return rule instanceof CSSImportRule
          ? rule.styleSheet?.cssRules.length
          : 0;
      }),
    )
    .toBe(1);
  await importer.evaluate((style: HTMLStyleElement) => {
    const rule = style.sheet?.cssRules[0];
    if (!(rule instanceof CSSImportRule)) throw new Error("no import");
    const inside = rule.styleSheet?.cssRules[0];
    if (inside instanceof CSSStyleRule) inside.style.background = "#ff0";
  });

  expect((await rows(page, await draw("t", "div")))[0]).toBe("#ffff00");
});

test("of two imports of one sheet the last wins in the drawing, as in the page", async ({
  page,
}) => {
  const { draw } = await openAlone(
    page,
    `<style>@import url(red.css);</style><style>div div{background:#00f}</style><style>@import url(red.css);</style><div></div>`,
    { "red.css": sheet("div div{height:40px;background:#f00}") },
  );

  expect((await rows(page, await draw("t", "div")))[0]).toBe("#ff0000");
});

test("an adopted sheet for print is left out of the drawing", async ({
  page,
}) => {
  const { draw } = await openAlone(
    page,
    `<style>div div{height:40px;background:#0a5}</style><div></div><script>const print=new CSSStyleSheet({media:"print"});print.replaceSync("div div{background:#f00}");document.adoptedStyleSheets=[print]</script>`,
    {},
  );

  expect((await rows(page, await draw("t", "div")))[0]).toBe("#00aa55");
});

test("a comment that reads like the start of a rule takes none from after it", async ({
  page,
}) => {
  const { draw } = await openAlone(
    page,
    `<style>/* the @media rules come later */div .first{background:#0a5}/* was { @media print */div .second{background:#ff0}</style><style>@import url(commented.css);</style><div class="first"></div><div class="second"></div><div class="third"></div>`,
    {
      "commented.css": sheet(
        "div div{height:40px}/* the @media rules come later */div .third{background:#f0f}",
      ),
    },
  );

  expect(await rows(page, await draw("t", "div"))).toEqual([
    "#00aa55",
    "#ffff00",
    "#ff00ff",
  ]);
});

/**
 * A blue ground behind the words of `content`, which are 6px to a character:
 * how far it goes says what was written.
 */
const spoken = (content: string): Served =>
  sheet(
    `.said::before{content:'${content}';display:inline-block;height:40px;font:10px monospace;white-space:pre;color:transparent;background:#00f}.after{height:40px;background:#0a5}`,
  );

/**
 * The words' ground within them and past their end, and the rule after. The
 * page may not read an imported file's rules, so what is drawn is what was made
 * of its text.
 */
const drawnWords = async (
  page: Page,
  content: string,
  within: number,
  past: number,
): Promise<Record<string, unknown>> => {
  const { draw } = await openAlone(
    page,
    `<style>@import url(said.css);</style><div class="said"></div><div class="after"></div>`,
    { "said.css": spoken(content) },
  );
  return read(page, await draw("t", "div"), {
    within: inPicture(within, 6),
    past: inPicture(past, 6),
    after: inPicture(100, 60),
  });
};

test("a string that reads like rules is drawn as it is written", async ({
  page,
}) => {
  // 21 characters; as the rules it reads like would be said, 38.
  expect(
    await drawnWords(page, ":root a:link @media {", 100, 170),
  ).toMatchObject({ within: "#0000ff", past: BARE, after: "#00aa55" });
});

test("a comment inside a string stays in it", async ({ page }) => {
  // 11 characters; with its comment emptied, 4.
  expect(await drawnWords(page, "/* shown */", 45, 90)).toMatchObject({
    within: "#0000ff",
    past: BARE,
    after: "#00aa55",
  });
});

test("an escaped quote in a class name begins no string", async ({ page }) => {
  // As Tailwind writes `font-['Inter']`, minified: what follows is on its line.
  const { draw } = await openAlone(
    page,
    `<script>document.documentElement.dataset.theme="x"</script><style>div>div,div>a{display:block;height:40px}.font-\\[\\'Inter\\'\\]{font-family:'Inter'}:root[data-theme="x"] .first{background:#0a5}@media (hover:hover){.second{background:#ff0}}a.third:link{background:#f0f}</style><div class="first"></div><div class="second"></div><a class="third" href="#z"></a>`,
    {},
  );

  expect(await rows(page, await draw("t", "div"))).toEqual([
    "#00aa55",
    "#ffff00",
    "#ff00ff",
  ]);
});

test("a class name that holds a rule is not rewritten as one", async ({
  page,
}) => {
  // As Tailwind writes `[@media(min-width:1px)]:…`, `[&:link]:…` and
  // `[&:not(:root)]:…`.
  const { draw } = await openAlone(
    page,
    `<style>div>div,div>a{display:block;height:40px}@media (min-width:1px){.\\[\\@media\\(min-width\\:1px\\)\\]\\:on{background:#0a5}}.\\[\\&\\:link\\]\\:on:link{background:#ff0}.\\[\\&\\:not\\(\\:root\\)\\]\\:on:not(:root){background:#f0f}</style><div class="[@media(min-width:1px)]:on"></div><a class="[&:link]:on" href="#z"></a><div class="[&:not(:root)]:on"></div>`,
    {},
  );

  expect(await rows(page, await draw("t", "div"))).toEqual([
    "#00aa55",
    "#ffff00",
    "#ff00ff",
  ]);
});

test("a slash and a star in an unquoted address begin no comment", async ({
  page,
}) => {
  // In a file the page may not read, so what is written is made of its text.
  const { draw } = await openAlone(
    page,
    `<style>@import url(starred.css);</style><div class="after"></div>`,
    {
      "starred.css": sheet(
        ".before{background:url(x/*.png)}.after{height:40px;background:#0a5}",
      ),
    },
  );

  expect((await rows(page, await draw("t", "div")))[0]).toBe("#00aa55");
});

// A redirect cannot be served to the board here: its second request goes to the
// network. The board is told that it was one.
const MOVED = `<script>
const fetched = window.fetch.bind(window);
window.fetch = async (address, options) => {
  const response = await fetched(address, options);
  if (String(address).endsWith("/moved.png"))
    Object.defineProperty(response, "redirected", { value: true });
  return response;
};
</script>`;

test("a file of another site is drawn only where its answer says it can be kept", async ({
  page,
}) => {
  const said: Record<string, string> = {
    "kept.png": "max-age=600",
    "unstored.png": "no-store",
    "unchecked.png": "max-age=600, no-cache",
    "moved.png": "max-age=600",
    // Stale again before a person has read what they are sending.
    "brief.png": "max-age=10",
  };
  const picked = await colourFile(page, "#0a5");
  await page.route(`${ELSEWHERE}/**`, (route) =>
    route.fulfill({
      contentType: picked.type,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": said[new URL(route.request().url()).pathname.slice(1)],
      },
      body: picked.body,
    }),
  );
  const drawn: Record<string, unknown> = {};

  for (const name of Object.keys(said)) {
    const { draw } = await openAlone(
      page,
      `${MOVED}<div style="height:40px;background:url(${ELSEWHERE}/${name})"></div>`,
      {},
    );
    const picture = await draw("t", "div");
    drawn[name] = picture === null ? "refused" : (await rows(page, picture))[0];
  }

  expect(drawn).toEqual({
    "kept.png": "#00aa55",
    "unstored.png": "refused",
    "unchecked.png": "refused",
    "moved.png": "refused",
    "brief.png": "refused",
  });
});

/** The one thing by which the drawing tells WebKit from another engine. */
const ONLY_WEBKIT_KNOWS = 'filter(url("a"), opacity(1))';

// This pins our side of the path WebKit takes, not the engine: Chromium is told
// it is WebKit, and `createImageBitmap` is stood in for, since Chromium does not
// let a canvas be read after its own bitmap of a drawing.
test("WebKit's way to a picture gives the right pixels, and refuses its date field", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}div{position:absolute;left:100px;width:200px;height:60px}</style></head><body><div data-tid="t" style="top:100px;background:url(back.png)"><div style="left:0;top:0;width:40px;height:20px;background:#0f0"></div></div><div data-tid="dated" style="top:300px"><input type="date"></div></body></html>`,
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: { "back.png": await colourFile(page, "#a05") },
  });
  expect(await draw("dated", "div")).not.toBeNull();
  await frame.locator("body").evaluate((_body, onlyWebKit) => {
    const supports = CSS.supports.bind(CSS);
    Reflect.set(
      CSS,
      "supports",
      (property: string, value: string) =>
        value === onlyWebKit || supports(property, value),
    );
    type AsCalled = [
      image: CanvasImageSource,
      left: number,
      top: number,
      width: number,
      height: number,
      resized: { resizeWidth: number; resizeHeight: number },
    ];
    Reflect.set(window, "createImageBitmap", (...asked: AsCalled) => {
      const [image, left, top, width, height, resized] = asked;
      const bitmap = document.createElement("canvas");
      bitmap.width = resized.resizeWidth;
      bitmap.height = resized.resizeHeight;
      const to = [0, 0, bitmap.width, bitmap.height] as const;
      bitmap
        .getContext("2d")
        ?.drawImage(image, left, top, width, height, ...to);
      document.body.dataset.bitmap = "made";
      return Promise.resolve(bitmap);
    });
  }, ONLY_WEBKIT_KNOWS);

  const picture = await draw("t", "div");

  await expect(frame.locator("body")).toHaveAttribute("data-bitmap", "made");
  expect(
    await read(page, picture, {
      inFront: inPicture(20, 10),
      behind: inPicture(120, 30),
      around: inPicture(-10, -10),
    }),
  ).toEqual({
    size: size(200 + 2 * MARGIN, 60 + 2 * MARGIN),
    inFront: "#00ff00",
    behind: "#aa0055",
    around: "#282828",
  });
  expect(await draw("dated", "div")).toBeNull();
});

test("a form group picked itself is drawn, with the page around it", async ({
  page,
}) => {
  const { draw } = await openPage(page, {
    html: `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:40px"><fieldset data-tid="t" style="margin:0;width:200px;height:100px;box-sizing:border-box"><legend>Delivery</legend>text</fieldset></body></html>`,
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });

  expect(await read(page, await draw("t", "fieldset"), {})).toEqual({
    size: size(200 + 2 * MARGIN, 100 + 2 * MARGIN),
  });
});

test("a page of more than 5,000 elements is not begun", async ({ page }) => {
  const { frame, draw } = await openPage(page, {
    html: alone(""),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });
  const fillTo = (parts: number): Promise<number> =>
    frame.locator("body").evaluate((body, wanted) => {
      for (let n = document.querySelectorAll("*").length; n < wanted; n += 1)
        body.append(document.createElement("i"));
      return document.querySelectorAll("*").length;
    }, parts);

  expect(await fillTo(5_000)).toBe(5_000);
  expect(await draw("t", "div")).not.toBeNull();
  expect(await fillTo(5_001)).toBe(5_001);
  expect(await draw("t", "div")).toBeNull();
});

// Both are wider than their view, so each has a bar along its foot.
const FIXED_AT_THE_FOOT = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div style="width:1400px;height:60px">wide</div><div data-tid="t" style="position:fixed;bottom:0;left:40px;width:300px;height:40px;background:#fc0"></div></body></html>`;
const FIXED_GROUND = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:repeating-linear-gradient(0deg,#0006 0 3px,#fff 3px 40px) fixed}</style></head><body><div style="width:1400px;height:60px">wide</div><div data-tid="t" style="margin:100px 0 0 40px;width:300px;height:90px;border:1px solid red"></div></body></html>`;
const WIDE = {
  kind: "board",
  limit: "unhurried",
  size: { width: 700, height: 420 },
  files: {},
} as const;

test("where the page's bars take room, what is fixed to its foot is drawn in place, and a fixed ground is refused", async ({
  page,
  playwright,
  launchOptions,
  channel,
  baseURL,
}) => {
  // Here the bars take no room, as headless Chrome has it: the ground is drawn.
  const hidden = await openPage(page, { ...WIDE, html: FIXED_GROUND });
  expect(await hidden.draw("t", "div")).not.toBeNull();

  const browser = await playwright.chromium.launch({
    ...launchOptions,
    channel,
    ignoreDefaultArgs: ["--hide-scrollbars"],
  });
  try {
    const shown = await browser.newPage({ baseURL });
    await shown.goto(fixture("element-drawing"));
    await shown.waitForFunction(() => "__drawing" in window);
    const foot = await openPage(shown, { ...WIDE, html: FIXED_AT_THE_FOOT });
    expect(
      await foot.frame
        .locator("html")
        .evaluate((root) => window.innerHeight - root.clientHeight),
    ).toBeGreaterThan(0);

    // Above the bar, as on the page. Any lower, and the picture would have the
    // page where the element is.
    expect(
      await read(shown, await foot.draw("t", "div"), {
        element: inPicture(10, 5),
      }),
    ).toEqual({
      size: size(300 + 2 * MARGIN, 40 + MARGIN),
      element: "#ffcc00",
    });

    const ground = await openPage(shown, { ...WIDE, html: FIXED_GROUND });
    expect(await ground.draw("t", "div")).toBeNull();
  } finally {
    await browser.close();
  }
});

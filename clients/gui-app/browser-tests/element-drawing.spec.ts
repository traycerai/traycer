import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  expect,
  test,
  type CDPSession,
  type FrameLocator,
  type Page,
} from "@playwright/test";

import type { DrawingFixture } from "../src/__tests__/browser/element-drawing-fixture.ts";
import { chromeLaunchOptions, fixture } from "./support/fixtures.ts";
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
  launchOptions: chromeLaunchOptions(["--force-device-scale-factor=2"]),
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
  /** Hands the page a request to draw as it is, past what the app would send. */
  readonly drawBy: (
    target: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  /** What the page says of the element at a point. */
  readonly pick: (
    x: number,
    y: number,
  ) => Promise<Readonly<Record<string, unknown>>>;
  /** Where the app shows a comment on the element that a selector names. */
  readonly commentPlace: (selector: string) => Promise<unknown>;
  /** The picture that a Send has of an element, by what was said at its pick. */
  readonly send: (
    picked: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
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

interface PageInput {
  readonly html: string;
  readonly kind: "board" | "page";
  readonly size: { readonly width: number; readonly height: number };
  /** The artifact's own files, by their path beside the page. */
  readonly files: Readonly<Record<string, Served>>;
  readonly limit: "app" | "unhurried";
}

/**
 * The files of one site that are not the artifact's own, by their path on it.
 * Each answers according to what the request accepts.
 */
type Others = Readonly<Record<string, (accept: string) => Served>>;

/** The document the app serves for the page, listing these files as its own. */
async function documentOf(
  page: Page,
  input: PageInput,
  served: {
    readonly files: Readonly<Record<string, number>>;
    readonly scheme: "https:" | "http:";
  },
): Promise<string> {
  const document = await page.evaluate(
    ({ html, kind, limit, served }) =>
      (window as FixtureWindow).__drawing?.documentOf(
        html,
        kind,
        limit,
        served,
      ),
    { html: input.html, kind: input.kind, limit: input.limit, served },
  );
  if (document === undefined) throw new Error("the fixture is not there");
  return document;
}

/** Frames the address, to draw the elements of the page there. */
async function frameAt(
  page: Page,
  url: string,
  size: PageInput["size"],
): Promise<OpenPage> {
  await page.evaluate(
    ({ url, size }) => (window as FixtureWindow).__drawing?.show(url, size),
    { url, size },
  );
  const frame = page.frameLocator('iframe[title="drawn"]');
  // Every size here is of such a screen.
  expect(
    await frame.locator("html").evaluate(() => window.devicePixelRatio),
  ).toBe(SCALE);
  const drawBy: OpenPage["drawBy"] = (target) =>
    page.evaluate(
      async ({ target, behind }) => {
        const drawing = (window as FixtureWindow).__drawing;
        if (drawing === undefined) throw new Error("the fixture is not there");
        return drawing.draw(target, behind);
      },
      {
        target,
        behind: { backdrop: BACKDROP, colorScheme: "dark" as const },
      },
    );
  return {
    frame,
    draw: (tid, tagName) => drawBy({ tid, tagName }),
    drawBy,
    commentPlace: (selector) =>
      page.evaluate(async (selector) => {
        const drawing = (window as FixtureWindow).__drawing;
        if (drawing === undefined) throw new Error("the fixture is not there");
        return drawing.commentPlace(selector);
      }, selector),
    send: (picked) =>
      page.evaluate(async (picked) => {
        const drawing = (window as FixtureWindow).__drawing;
        if (drawing === undefined) throw new Error("the fixture is not there");
        return drawing.send(picked);
      }, picked),
    pick: (x, y) =>
      page.evaluate(
        async (point) => {
          const drawing = (window as FixtureWindow).__drawing;
          if (drawing === undefined)
            throw new Error("the fixture is not there");
          return drawing.pick(point);
        },
        { x, y },
      ),
  };
}

/** Frames the page at `OWN`, with its files and others on the same site. */
async function openSite(
  page: Page,
  input: PageInput,
  others: Others,
): Promise<OpenPage> {
  const listed = Object.fromEntries(
    Object.entries(input.files)
      .filter(([, file]) => !file.type.startsWith("text/html"))
      .map(([name, file]) => [
        `/${decodeURIComponent(name)}`,
        Buffer.byteLength(file.body),
      ]),
  );
  const served = await documentOf(page, input, {
    files: listed,
    scheme: "https:",
  });
  const files: Readonly<Record<string, Served>> = {
    ...input.files,
    "page.html": { type: "text/html; charset=utf-8", body: served },
  };
  const answers: Others = {
    ...Object.fromEntries(
      Object.entries(files).map(([name, file]) => [name, () => file]),
    ),
    ...others,
  };
  await page.route(`${OWN}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!Object.hasOwn(answers, name)) {
      await route.fulfill({ status: 404, body: "" });
      return;
    }
    const file = answers[name](
      (await route.request().headerValue("accept")) ?? "",
    );
    await route.fulfill({
      contentType: file.type,
      // As the desktop serves an artifact's files.
      headers: {
        "Content-Security-Policy":
          "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'none'; base-uri 'none'",
        "Access-Control-Allow-Origin": "*",
      },
      body: file.body,
    });
  });
  return frameAt(page, `${OWN}/page.html`, input.size);
}

/** Frames the HTML as the app's board, beside the files it names. */
const openPage = (page: Page, input: PageInput): Promise<OpenPage> =>
  openSite(page, input, {});

/**
 * The colours at places of an area of the framed view: on the screen, and in a
 * picture that should be of that area.
 */
async function screenAndPicture(
  page: Page,
  picture: string | null,
  area: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  places: Readonly<Record<string, readonly [number, number]>>,
): Promise<{
  readonly screen: Record<string, unknown>;
  readonly picture: Record<string, unknown>;
}> {
  const view = await page.locator('iframe[title="drawn"]').boundingBox();
  if (view === null) throw new Error("no page is framed");
  const shot = await page.screenshot({
    scale: "css",
    clip: { ...area, x: view.x + area.x, y: view.y + area.y },
  });
  const screen = await read(
    page,
    `data:image/png;base64,${shot.toString("base64")}`,
    places,
  );
  delete screen.size;
  const inPicture = Object.entries(places).map(
    ([name, [x, y]]) => [name, [x * SCALE, y * SCALE] as const] as const,
  );
  return {
    screen,
    picture: await read(page, picture, Object.fromEntries(inPicture)),
  };
}

/** How far apart two colours are, in the channel that differs most. */
function apartBy(one: unknown, other: unknown): number {
  const channels = (colour: unknown): number[] =>
    [1, 3, 5].map((at) =>
      Number.parseInt(String(colour).slice(at, at + 2), 16),
    );
  const others = channels(other);
  return Math.max(
    ...channels(one).map((value, at) => Math.abs(value - others[at])),
  );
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
#link{left:160px;top:60px;color:#fff;background:#f0f}
#inserted{left:240px;top:60px}#adopted{left:320px;top:60px}
#photo{left:400px;top:60px}#tiled{left:480px;top:60px;background:url(tile.png)}
#over{left:0;top:120px}#over img{position:absolute;inset:0;width:100%;height:100%}#over b{position:relative;color:#af0;font-weight:400}
#plain{left:80px;top:120px}
#patterned{left:0;top:180px}
#labelled{position:absolute;left:160px;top:180px;height:30px;margin:0;padding:0;border:0;font:30px/30px monospace;background:#a80;color:#a80}
#many{position:absolute;left:320px;top:180px;width:80px;height:60px;margin:0;padding:0;border:0;background:#5c5}
#bracket{left:0;top:240px;background:url("photo (1).png")}
#quote{left:80px;top:240px;background:url("it's.png")}
#escaped{left:160px;top:240px;background:url(shot\\ \\(2\\).png)}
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
<span class="at" id="plain">&#9608;&#9608;</span>
<svg class="at" id="patterned"><pattern id="tiles" width="40" height="30" patternUnits="userSpaceOnUse"><image href="pattern.png" width="40" height="30" preserveAspectRatio="none"/></pattern><rect width="40" height="30" fill="url(#tiles)"/></svg>
<input type="submit" id="labelled"><select id="many" multiple size="3"><option>&#160;</option></select>
<div class="at" id="bracket"></div><div class="at" id="quote"></div><div class="at" id="escaped"></div>
<div class="at" id="vector"></div>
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
      urlInAFile: inPicture(568, 255),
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
    urlInAFile: "#9977ff",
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
<open-part class="item" data-tid="open" style="left:400px;top:180px"></open-part>
<div class="item" data-tid="frame" style="left:580px;top:180px;background:#333"><iframe srcdoc="inside"></iframe></div>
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
customElements.define("open-part",class extends HTMLElement{connectedCallback(){this.attachShadow({mode:"open"}).textContent="part"}});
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
      "set.png": await colourFile(page, "#f0f"),
      "button.png": await colourFile(page, "#0ff"),
    },
  });
  await expect
    .poll(() =>
      frame
        .locator("img")
        .evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBe(8);

  const refused: Record<string, string> = {
    video: "video",
    webgl: "canvas",
    picture: "img",
    background: "div",
    shadow: "div",
    open: "open-part",
    frame: "div",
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

test("an element of a scrolled page is drawn where it is, sharp, and one out of view not at all", async ({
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
  expect(await read(page, await draw("second", "div"), points)).toEqual({
    size: pictureSize,
    box: "#00ff00",
    around: "#004400",
  });
  // The two passages out of view on either side.
  expect(await draw("first", "div")).toBeNull();
  expect(await draw("third", "div")).toBeNull();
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
      frame.locator('[data-tid="far"]').evaluate((box) => ({
        line: box.previousElementSibling?.getBoundingClientRect().height,
        fontLoaded: document.fonts.check("16px Uneven"),
      })),
    )
    .toEqual({ line: 17, fontLoaded: true });

  // With no lines above it, the box at the top is where the page has it in the
  // image as well. Under 200 of them the other comes out 200 pixels away, and
  // its picture would be of the green that follows it.
  expect(
    await read(page, await draw("top", "div"), { middle: inPicture(100, 20) }),
  ).toMatchObject({ middle: "#ff0000" });
  await frame.locator('[data-tid="far"]').evaluate((box) => {
    box.scrollIntoView();
  });
  expect(await draw("far", "div")).toBeNull();
});

// What follows stands alone on a page, since most of it refuses the whole page.
const BOX = "width:80px;height:80px;background:red";
const SHAPES =
  '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><filter id="f"><feFlood flood-color="lime"/></filter><clipPath id="c"><rect width="30" height="80"/></clipPath><linearGradient id="g"><stop stop-color="lime"/></linearGradient><marker id="k" markerWidth="6" markerHeight="6" refX="3" refY="3"><circle cx="3" cy="3" r="3" fill="lime"/></marker><path id="p" d="M0 40H80" fill="none"/></svg>';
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
 * A part that takes no room and paints nothing, at the foot of the element. By
 * it a drawing can tell where the element stands, so that what the element holds
 * is refused, or drawn, for what it is, also where that is its only other part.
 */
const PLAIN_PART =
  '<i style="position:absolute;margin:105px 0 0 150px;width:10px;height:10px"></i>';

/**
 * A page whose one element, 200 by 120, holds the HTML, with room around it for
 * the margin of its picture.
 */
const alone = (html: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body><div data-tid="t" style="margin:40px;width:200px;height:120px">${PLAIN_PART}${html}</div><script>CSS.paintWorklet?.addModule(URL.createObjectURL(new Blob(["registerPaint('dots',class{paint(c){c.fillRect(0,0,9,9)}})"],{type:"text/javascript"})))</script></body></html>`;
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

/** Two elements with one file behind each, in backgrounds that differ. */
const behindTwo = (file: string): string =>
  `<style>.one{background:url(${file})}.two{background:linear-gradient(transparent,transparent),url(${file})}</style><div class="one" style="height:40px"></div><div class="two" style="height:40px"></div>`;

// What is only just too much is written out, not worked out from the limit, so
// that a limit raised turns those rows red.
/** A photo whose address alone is just too much. */
const HEAVY_ADDRESS = `data:image/png;base64,${photo(1_150_000).toString("base64")}`;
/** The text of a rule that is just too long, as a script writes it. */
const longRule = (selector: string): string =>
  `'${selector}{--a:"'+"a".repeat(1_520_000)+'"}'`;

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
    "own.css": sheet("div>div{height:40px}.a{background:#0a5}"),
    "other.css": sheet("div>div{height:40px}.a{background:#ff0}"),
    "imports.css": sheet("@import url(other.css);.y{color:red}"),
    "escaped-imports.css": sheet('@\\69mport "other.css";.y{color:red}'),
    "latin.css": {
      type: "text/css",
      body: Buffer.from(
        '@charset "windows-1252";.y::before{content:"\xe9\xe8"}',
        "latin1",
      ),
    },
    // Its bytes are UTF-8, and it says that they are not.
    "says-latin.css": sheet('@charset "windows-1252";.y::before{content:"é"}'),
    "letters.css": spoken("é→é→é→é→"),
    "japanese.css": {
      type: "text/css",
      body: Buffer.concat([
        Buffer.from('@charset "iso-2022-jp";.'),
        Buffer.from("1b2442467c1b2842", "hex"),
        Buffer.from("{background:#0a5}"),
      ]),
    },
    "figtree.woff2": figtree(),
    "yellow.png": await colourFile(page, "#ff0"),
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
  "a first marker of a file": `<svg width="80" height="80"><path d="M10 40H60" stroke="red" style="marker-start:url(ref.svg#k)"/></svg>`,
  "a middle marker of a file": `<svg width="80" height="80"><path d="M10 40H40V60" stroke="red" style="marker-mid:url(ref.svg#k)"/></svg>`,
  "content of a file": `<style>.c::before{content:url(still.png)}</style><div class="c"></div>`,
  "a mask of a file": `<div style="${BOX};-webkit-mask-image:url(still.png)"></div>`,
  "a border image of a file": `<div style="${BOX};border:9px solid;border-image-source:url(still.png)"></div>`,
  "a list mark of a file": `<ul><li style="list-style-image:url(still.png)">item</li></ul>`,
  "a filter of a file": `<div style="${BOX};filter:url(ref.svg#f)"></div>`,
  "a path of a file to move along": `<div style="${BOX};offset-path:url(ref.svg#p)"></div>`,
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
  "a number an ended animation holds": `<style>@property --n{syntax:"<integer>";inherits:false;initial-value:0}@keyframes up{to{--n:248}}#n{animation:up .1s both;counter-reset:n var(--n)}#n::after{content:counter(n) " orders"}</style><h2><span id="n"></span></h2>`,
  "rows that came in, then scrolled": `<style>@keyframes in{from{translate:0 9px}to{translate:0 0}}.l p{animation:in .1s both}</style><div class="l" style="height:60px;overflow:auto"><p>a<p>b<p>c<p>d</div>`,
  "glass over stripes": `<div style="height:100%;background:repeating-linear-gradient(90deg,#000 0 4px,#fff 4px 8px)"><div style="width:100px;height:60px;backdrop-filter:blur(4px)"></div></div>`,
  "a picture that is not there": `<img src="none.png">`,
  "a picture that cannot be shown": `<img src="broken.png">`,
  "an import that a script replaced": `<style id="s">@import url(own.css);</style><div class="a"></div><script>const imports=document.querySelector("#s").sheet;imports.deleteRule(0);imports.insertRule("@import url(other.css);",0)</script>`,
  "a linked sheet with an import": `<link rel="stylesheet" href="imports.css">`,
  "a linked sheet with an import written in escapes": `<link rel="stylesheet" href="escaped-imports.css">`,
  "a linked sheet in windows-1252": `<link rel="stylesheet" href="latin.css">`,
  "a linked sheet that says it is in other letters than it is": `<link rel="stylesheet" href="says-latin.css">`,
  "a selector by an attribute the copy takes away": `<style>img[srcset]{border:9px solid #d0d}</style><img srcset="still.png 1x" width="80">`,
  "a selector by an address the copy rewrites": `<style>img[src$=".png"]{border:9px solid #d0d}</style><img src="still.png" width="80">`,
  "a selector of all that is in a drawing": `<style>svg *{background:#d0d}</style><svg width="40" height="40"><rect width="40" height="40" fill="red"/></svg>`,
  // The image the copy goes into is a drawing itself.
  "a variable that a rule for drawings sets, used on the page": `<style>svg{--c:#0a0}</style><div style="background:var(--c,#dd0);height:40px"></div><svg width="40" height="40"></svg>`,
  "important in a layer": `<style>@layer a{div div::before{content:"";display:block;height:40px;background:url(still.png)!important}}</style><div></div>`,
  "a link in the browser's colour": `<a href="#x">plain</a>`,
  "a rule for a visited link": `<style>a{color:#0a0}a:visited{color:#d0d}</style><a href="#x">mine</a>`,
  "a rule for all but followed links": `<style>a:not(:visited){color:#d0d}</style><a href="#x">mine</a>`,
  // The link has a colour of its own, so that only the rule can refuse it.
  "a rule that a followed link meets": `<style>a:not(:link){color:#d0d}</style><a href="#x" style="color:#0a0">mine</a>`,
  // The rule inside applies, though the one around it meets nothing.
  "a rule in a rule that meets nothing itself": `<style>.unused{#target:not(&){background:red!important}}</style><div id="target" style="height:40px"></div>`,
  "a linked sheet in seven-bit letters of another kind": `<link rel="stylesheet" href="japanese.css"><div class="日" style="height:40px"></div>`,
  "a canvas blended with its ground": `<canvas id="k" width="80" height="40" style="background-blend-mode:multiply"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "a canvas blended with what is behind it": `<canvas id="k" width="80" height="40" style="mix-blend-mode:multiply"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  // In the image the page is in a drawing, so the first of the two would win.
  "a list for what is in a drawing, and for the page": `<style>svg .card,.card{background:red}.card{background:green}</style><div class="card" style="height:40px"></div>`,
  "a canvas with a shadow inside it": `<canvas id="k" width="80" height="40" style="box-shadow:inset 0 0 0 4px red"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "a gradient on the root of a page shorter than its view": `<style>:root{background:linear-gradient(red,blue)}</style>words`,
  "a gradient on a root as high as its view, on a scrolled page": `<style>:root{height:100%;background:linear-gradient(red,blue)}</style>${styled("margin-top:700px")}x`,
  "a ground of the body's, behind a clear root": `<style>:root{background:transparent}body{margin:20px;background:#0a5}</style>words`,
  "an element below the view": `${styled("margin-top:700px")}x`,
  "a focused field": `<input id="f">`,
  // Its file is another than `src`, whose size the copy would not know.
  "a picture of another density shown at its own size": `<img src="still.png" srcset="yellow.png 2x" style="width:40px;height:40px;object-fit:none">`,
  // The source's file and the fallback's are one, so only its density differs.
  "a logo for another screen, the same file as its fallback": `<picture><source srcset="yellow.png 2x"><img src="yellow.png" style="width:40px;height:40px;object-fit:none"></picture>`,
  "a notes field with its grip": `<textarea></textarea>`,
  "a font that a script added": `<div style="font:30px Extra,serif">x</div><script>new FontFace("Extra","url(figtree.woff2)").load().then((face)=>document.fonts.add(face))</script>`,
  // The image the copy goes into takes the 1x one.
  "an image set of two": `<div style="height:40px;background-image:image-set(url(still.png) 1x, url(yellow.png) 2x)"></div>`,
  "an empty address": `<div style="height:40px;background:url(&quot;&quot;)"></div>`,
  "a date field": `<input type="date">`,
  "a font named for old browsers": `<style>@font-face{font-family:q;src:url("nope.eot?#iefix")}</style><div style="${BOX}">x</div>`,
  "a filter that draws a picture": `<svg width="40" height="40"><filter id="f"><feImage href="still.png"/></filter><rect width="40" height="40" filter="url(#f)"/></svg>`,
  "the shape of a picture": `<div style="width:140px"><img src="still.png" style="float:left;width:60px;shape-outside:url(half.png)">words around it that go on</div>`,
  "five photos of 0.5 MB": HALF_MEGABYTES.map(
    (name) => `<img src="${name}">`,
  ).join(""),
  "a photo of 0.7 MB shown four times": `<img src="700k.png">`.repeat(4),
  // Said for its length alone: nothing of it is needed in the picture.
  "a photo of 1.6 MB": `<img src="1600k.png">`,
  "text of 1.52 million characters": `<p hidden></p><script>document.querySelector("p").textContent="a".repeat(1_520_000)</script>`,
  // Chinese characters, of three bytes each: few characters, and 1.56 MB.
  "text of 0.52 million Chinese characters": `<p hidden></p><script>document.querySelector("p").textContent=String.fromCharCode(0x6f22).repeat(520_000)</script>`,
  "0.8 MB of text and a photo of 0.8 MB": `<p hidden></p><script>document.querySelector("p").textContent="a".repeat(800_000)</script><img src="800k.png">`,
  "a heavy photo in the address of a srcset": `<img srcset="${HEAVY_ADDRESS}">`,
  "a heavy photo in the address of a picture's source": `<picture><source srcset="${HEAVY_ADDRESS}"><img></picture>`,
  "a long rule that a script put in a style": `<style id="s"></style><script>s.sheet.insertRule(${longRule("div")})</script>`,
  "a long rule in an adopted sheet": `<script>const sheet=new CSSStyleSheet();sheet.replaceSync(${longRule("div")});document.adoptedStyleSheets=[sheet]</script>`,
  "a canvas over a gradient": `<canvas id="k" width="80" height="40" style="background:linear-gradient(red,blue)"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "a long rule that a script put in a linked sheet": `<link rel="stylesheet" crossorigin href="linked.css">`,
  // Two rules of the image hold it, each in full.
  "a photo of 1 MB behind two elements whose backgrounds differ":
    behindTwo("1000k.png"),
  "a picture of 0.3 MB that 200 elements show": `<style>i{display:inline-block;width:5px;height:5px;background:url(data:image/png;base64,${photo(300_000).toString("base64")})}</style>${"<i></i>".repeat(200)}`,
  "a shorthand of a variable, in a style a script added to": `<style id="s">.v{${VARIABLE_SHORTHAND}}</style><div class="v" style="height:40px"></div><script>s.sheet.insertRule("x{}")</script>`,
  "a shorthand of a variable, in an adopted sheet": `<div class="v" style="height:40px"></div><script>const sheet=new CSSStyleSheet();sheet.replaceSync(".v{${VARIABLE_SHORTHAND}}");document.adoptedStyleSheets=[sheet]</script>`,
  "a shorthand of a variable, in a style attribute a script changed": `<div id="v" style="height:40px;--x:red;background:var(--x)"></div><script>v.style.backgroundSize="10px"</script>`,
  "a text that a script marked": marked("mine"),
  // What no script can ask for later.
  "a property that a script registered": `<script>CSS.registerProperty({name:"--c",syntax:"<color>",inherits:false,initialValue:"green"})</script>`,
  "a closed shadow that a script made": `<div id="h" style="${BOX}"></div><script>h.attachShadow({mode:"closed"}).textContent="in"</script>`,
  "a closed shadow written in the page": `<div style="${BOX}"><template shadowrootmode="closed">in</template></div>`,
  "two sets of styles with titles": `<style title="a">.c{color:red}</style><style title="b">.c{color:blue}</style>`,
  "an alternate sheet with a title": `<link rel="alternate stylesheet" title="b" href="own.css">`,
  "a ground that the body takes from the root": `<style>body{background:inherit}</style>`,
  "a ground that the body's own style takes from the root": `<script>document.body.style.background="inherit"</script>`,
  "all that the body takes from the root": `<style>body{all:inherit}</style>`,
  "a closed shadow written in capitals": `<div style="${BOX}"><template SHADOWROOTMODE="CLOSED">in</template></div>`,
  "a closed shadow written with its mode spaced out": `<div style="${BOX}"><template shadowrootmode = "closed">in</template></div>`,
  "a ground colour that the body takes from the root": `<style>body{background-color:inherit}</style>`,
  // In the image the page is in a drawing.
  "a drawing in brackets, in a rule for what is in none": `<style>:is(svg,.none) .card,.card{color:red}</style><div class="card">word</div>`,
  "a dialog open over the page, in a corner": `<dialog id="d" style="margin:auto 0 0 auto;width:60px;height:30px">Hi</dialog><script>d.showModal();d.blur()</script>`,
  "a popover with a backdrop, in a corner": `<style>#d::backdrop{background:#0008}</style><div id="d" popover="manual" style="margin:auto 0 0 auto;width:60px;height:30px">Hi</div><script>d.showPopover()</script>`,
  "a ground picture blended with its colour": `<style>html{height:100%;background:linear-gradient(90deg,#fff,#f80) #37a!important;background-blend-mode:multiply!important}</style>`,
  // Shown twice as large, its shadow is as well: it reaches 140 px.
  "a preview shown larger, whose shadow reaches in": `<iframe srcdoc="Preview" style="position:absolute;left:390px;top:60px;width:25px;height:32px;transform:scale(2);transform-origin:0 0;border:0;box-shadow:-70px 0 0 #ed1837"></iframe>`,
  "a preview shown wider, whose shadow reaches in": `<iframe srcdoc="Preview" style="position:absolute;left:390px;top:60px;width:25px;height:32px;transform:scale(2,1);transform-origin:0 0;border:0;box-shadow:-70px 0 0 #ed1837"></iframe>`,
  "a preview shown taller, whose shadow reaches in": `<iframe srcdoc="Preview" style="position:absolute;left:100px;top:270px;width:25px;height:32px;transform:scale(1,2);transform-origin:0 0;border:0;box-shadow:0 -70px 0 #ed1837"></iframe>`,
  "a hidden box that reflects what shows in it, into the picture": `<div style="position:absolute;top:0;left:60px;visibility:hidden;-webkit-box-reflect:below 30px"><b style="visibility:visible">x</b></div>`,
  "a picture reflected into the picture": `<img src="still.png" style="position:absolute;top:0;left:60px;width:40px;height:20px;-webkit-box-reflect:below 30px">`,
  "a canvas reflected into the picture": `<canvas id="k" width="40" height="20" style="position:absolute;top:0;left:60px;-webkit-box-reflect:below 30px"></canvas><script>k.getContext("2d").fillRect(0,0,40,20)</script>`,
};

const DRAWN_ALONE: Record<string, string> = {
  // Neither is written into the picture, so neither is paid for.
  "a comment of 1.52 million characters in a style": longStyle(1_520_000),
  "a long rule that chooses nothing": `<style id="s"></style><script>s.sheet.insertRule(${longRule("x")})</script>`,
  "rules for links where the page has none": `<style>a:link{color:red}a:visited{color:#000}</style>words`,
  "a canvas with a shadow around it": `<canvas id="k" width="80" height="40" style="box-shadow:0 0 8px red"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "a picture of another density that fills its box": `<img src="still.png" srcset="yellow.png 2x" style="width:40px;height:40px;object-fit:cover">`,
  "a notes field with no grip": `<textarea style="resize:none"></textarea>`,
  "a still AVIF": `<img src="still.avif">`,
  "a still WebP": `<img src="still.webp">`,
  "a still PNG": `<img src="still.png">`,
  "a still SVG file": `<img src="still.svg">`,
  "a list not scrolled, of loose text": `<div style="height:60px;overflow:auto">a<br>b<br>c<br>d<br>e</div>`,
  "a select with a choice": `<select><option>one<option selected>two</select>`,
  "a list box with none chosen": `<select multiple size="3"><option>one<option>two</select>`,
  "a grid as the root": `<style>html{display:grid;place-items:center;height:100%}</style>x`,
  "an ended animation that lets go": `<style>@keyframes g{to{opacity:.3}}.g{animation:g 10ms}</style><div class="g" style="${BOX}"></div>`,
  "a canvas a script drew": `<canvas id="k" width="80" height="40"></canvas><script>k.getContext("2d").fillRect(5,5,20,20)</script>`,
  "a file called paint(1)": `<div style="${BOX};background:url('my paint(1).png')"></div>`,
  "a photo of 1 MB": `<img src="1000k.png">`,
  // Both writings of it are within the limit.
  "a photo of 0.5 MB behind two elements whose backgrounds differ":
    behindTwo("500k-a.png"),
  // Counted once, with the text it is in.
  "a photo of 0.9 MB in the page's own text": `<img src="data:image/png;base64,${photo(900_000).toString("base64")}">`,
  "a text that the app marked": marked("traycer-find-match"),
  "an outline away from its box": styled(
    "outline:3px dashed red;outline-offset:5px",
  ),
  "one set of styles with a title": `<style title="a">.c{background:#0a5}</style><div class="c" style="height:40px"></div>`,
  "a variable of the body's that is named like a ground": `<style>body{--background:inherit}</style>`,
  "two ground pictures, each blended as usual": `<style>html{height:100%;background:linear-gradient(#f80,#f80),linear-gradient(#07c,#07c)!important;background-blend-mode:normal,normal!important}</style>`,
  "a part that takes its card's ground": `<style>i{display:block;height:20px;background:inherit}</style><i></i>`,
  "two sheets with one title": `<style title="a">.c{color:red}</style><style title="a">.d{color:blue}</style>`,
  "a property registered in a sheet": `<style>@property --c{syntax:"<color>";inherits:false;initial-value:green}</style><div style="${BOX};background:var(--c)"></div>`,
  "an open shadow far from the picture": `<div id="h" style="position:absolute;top:800px">far</div><script>h.attachShadow({mode:"open"}).textContent="in"</script>`,
  "registrations that failed": `<script>try{CSS.registerProperty({name:"c"})}catch{}try{document.createElement("input").attachShadow({mode:"closed"})}catch{}</script>`,
  "a rule for what is not a drawing": `<style>.card>:not(svg),.none{color:red}</style><div class="card"><p>word</p></div>`,
  "a rule for what holds a drawing": `<style>.card:has(svg),.none{color:red}</style><div class="card"><svg width="20" height="20"></svg></div>`,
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

/** Scrolls the page until the element stands in the middle of its view. */
async function scrollToElement(frame: FrameLocator): Promise<void> {
  await frame.locator('[data-tid="t"]').evaluate((element) => {
    element.scrollIntoView({ block: "center" });
  });
}

/** What a page's markup cannot bring about, done or waited for. */
const BEFORE_ASKING: Partial<
  Record<string, (frame: FrameLocator) => Promise<void>>
> = {
  "a scrolled list of loose text": scrollTheList,
  "a scrolled pre": scrollTheList,
  "a long rule that a script put in a linked sheet": (frame) =>
    frame.locator("link").evaluate((link: HTMLLinkElement) => {
      link.sheet?.insertRule('div{--a:"' + "a".repeat(1_520_000) + '"}');
    }),
  "a scrolled list": scrollTheList,
  "a number typed wrong": (frame) =>
    frame.locator("input").pressSequentially("e"),
  "an ended animation that holds": haveEnded,
  "a number an ended animation holds": haveEnded,
  // The page reads the class name as 日, so its rule applies.
  "a focused field": (frame) => frame.locator("#f").focus(),
  "a gradient on a root as high as its view, on a scrolled page":
    scrollToElement,
  "a linked sheet in seven-bit letters of another kind": (frame) =>
    expect(frame.locator(".日")).toHaveCSS(
      "background-color",
      "rgb(0, 170, 85)",
    ),
  "a font that a script added": (frame) =>
    expect
      .poll(() =>
        frame
          .locator("body")
          .evaluate(() =>
            Array.from(document.fonts).some(
              (face) => face.family === "Extra" && face.status === "loaded",
            ),
          ),
      )
      .toBe(true),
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

// The app watches the calls by which a page makes a closed shadow, and the call
// stays the page's own.
const FILL_SHADOW =
  's.textContent="in";document.body.dataset.said=s.textContent';
const ownElement = (fields: string, filled: string): string =>
  `<script>customElements.define("x-own",class extends HTMLElement{${fields}connectedCallback(){const s=this.attachShadow({mode:"closed"});${filled}}})</script><x-own></x-own>`;
const NAMED_BY_THE_PAGE: Readonly<Record<string, string>> = {
  "an element with a field named matches": ownElement(
    'matches=["a"];',
    FILL_SHADOW,
  ),
  "other names of the page's own, and of the browser's": `<script>Object.defineProperty(ShadowRoot.prototype,"mode",{get(){throw new Error("mode")}});Reflect.apply=()=>{throw new Error("apply")};Function.prototype.call=()=>{throw new Error("call")};window.Element=null;window.ShadowRoot=null</script>${ownElement(
    'closest="b";getAttribute=null;constructor(){super();for(const name of ["localName","nodeType","constructor"])Object.defineProperty(this,name,{get(){throw new Error(name)}})}',
    `Object.defineProperty(s,"mode",{get(){throw new Error("mode")}});${FILL_SHADOW}`,
  )}`,
};
/** Out of the picture, so only a closed shadow keeps the page from one. */
const shadowFarOff = (mode: "open" | "closed"): string =>
  `<div id="h" style="position:absolute;top:800px"></div><script>const s=h.attachShadow({mode:"${mode}"});${FILL_SHADOW}</script>`;

const openScripted = (
  page: Page,
  kind: PageInput["kind"],
  script: string,
): Promise<OpenPage> =>
  openPage(page, {
    html: `<!doctype html><html><head><meta charset="utf-8"></head><body><script>addEventListener("error",(event)=>{document.body.dataset.error=event.message})</script>${script}<div data-tid="t" style="width:100px;height:40px;background:#eee">Card</div></body></html>`,
    kind,
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });

/** What a page came to as it loaded: what its shadow holds, and its error. */
async function cameTo(
  frame: FrameLocator,
): Promise<Readonly<Record<string, string | null>>> {
  const body = frame.locator("body");
  return {
    said: await body.getAttribute("data-said"),
    error: await body.getAttribute("data-error"),
  };
}

test("a page fills its closed shadow as it loads, whatever it has named or replaced", async ({
  page,
}) => {
  const got: Record<string, unknown> = {};
  const wanted: Record<string, unknown> = {};
  for (const kind of ["board", "page"] as const)
    for (const [name, script] of Object.entries(NAMED_BY_THE_PAGE)) {
      const { frame } = await openScripted(page, kind, script);
      got[`${kind}, ${name}`] = await cameTo(frame);
      wanted[`${kind}, ${name}`] = { said: "in", error: null };
    }
  expect(got).toEqual(wanted);
});

test("a page that has its closed shadow from the browser gets no picture, and one with an open shadow does", async ({
  page,
}) => {
  const got: Record<string, unknown> = {};
  const wanted: Record<string, unknown> = {};
  for (const kind of ["board", "page"] as const)
    for (const [mode, picture] of [
      ["closed", "none"],
      ["open", "drawn"],
    ] as const) {
      const { frame, draw } = await openScripted(
        page,
        kind,
        shadowFarOff(mode),
      );
      got[`${kind}, ${mode}`] = {
        ...(await cameTo(frame)),
        picture: (await draw("t", "div")) === null ? "none" : "drawn",
      };
      wanted[`${kind}, ${mode}`] = { said: "in", error: null, picture };
    }
  expect(got).toEqual(wanted);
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
    // The artifact's own, or it would not be asked for.
    files: { "stall.png": await colourFile(page, "#0a5") },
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
  // The image's rules hold it as well, so it is light.
  const address = `data:image/png;base64,${photo(100_000).toString("base64")}`;
  // One rule holds the address. Some show the picture alone, some under another
  // image, so their styles differ.
  const { frame, draw } = await openPage(page, {
    html: alone(`<script>
const fetched = window.fetch.bind(window);
window.fetch = (address, options) => {
  if (String(address).startsWith("data:image"))
    document.body.dataset.reads = String(Number(document.body.dataset.reads ?? 0) + 1);
  return fetched(address, options);
};
</script><style>i{display:inline-block;width:9px;height:9px;background-image:url(${address})}
.under{background-image:linear-gradient(transparent,transparent),url(${address})}</style>${"<i></i>".repeat(8)}${'<i class="under"></i>'.repeat(4)}`),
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
 * How the board answers a request for a file: never, or with a failure, which
 * comes once another file is asked for.
 */
type BoardAnswer = "never" | "fails";

/**
 * A page with an element for each of these files, which the board answers
 * itself. The body's `data-asked` names each file it was asked for.
 */
const boardFiles = (
  answers: Readonly<Record<string, BoardAnswer>>,
): string => `<script>
const answers = ${JSON.stringify(answers)};
const asked = [];
const names = [];
const failing = [];
window.asked = asked;
const fetched = window.fetch.bind(window);
window.fetch = (address, options) => {
  const name = String(address).split("/").pop();
  if (answers[name] === undefined) return fetched(address, options);
  asked.push(options.signal);
  names.push(name);
  document.body.dataset.asked = names.join();
  if (answers[name] === "fails") return new Promise((_, fail) => failing.push(fail));
  for (const fail of failing.splice(0))
    queueMicrotask(() => fail(new TypeError("the connection is lost")));
  return new Promise(() => {});
};
</script>${Object.keys(answers)
  .map(
    (name) => `<div style="height:40px;background-image:url(${name})"></div>`,
  )
  .join("")}`;

/**
 * The drawing of a page with such files, the names it asked for, and which of
 * its requests were ended.
 */
async function drawFromBoard(
  page: Page,
  answers: Readonly<Record<string, BoardAnswer>>,
  files: Readonly<Record<string, Served>>,
): Promise<{
  readonly picture: string | null;
  readonly asked: string | null;
  readonly ended: boolean[];
}> {
  const { frame, draw } = await openPage(page, {
    html: alone(boardFiles(answers)),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files,
  });
  const picture = await draw("t", "div");
  const asked = await frame.locator("body").getAttribute("data-asked");
  const ended = await frame
    .locator("body")
    .evaluate(() =>
      ((window as BoardWindow).asked ?? []).map((signal) => signal.aborted),
    );
  return { picture, asked, ended };
}

const heavy = (bytes: number): Served => ({
  type: "image/png",
  body: photo(bytes),
});

// A browser opens few connections to a server, so one left open keeps the next
// try waiting. There are two tries.
test("a file the artifact says is too large is not asked for", async ({
  page,
}) => {
  const answer = await drawFromBoard(
    page,
    { "waiting.png": "never", "large.png": "never" },
    { "waiting.png": heavy(1000), "large.png": heavy(3_000_000) },
  );

  expect(answer).toEqual({
    picture: null,
    asked: "waiting.png,waiting.png",
    ended: [true, true],
  });
});

test("files that are each light enough are refused for what they weigh together, before the second is asked for", async ({
  page,
}) => {
  const answer = await drawFromBoard(
    page,
    { "one.png": "never", "other.png": "never" },
    { "one.png": heavy(800_000), "other.png": heavy(800_000) },
  );

  expect(answer).toEqual({
    picture: null,
    asked: "one.png,one.png",
    ended: [true, true],
  });
});

test("a file that fails ends the request of one that is still coming", async ({
  page,
}) => {
  const { picture, ended } = await drawFromBoard(
    page,
    { "lost.png": "fails", "coming.png": "never" },
    { "lost.png": heavy(1000), "coming.png": heavy(1000) },
  );

  expect(picture).toBeNull();
  expect(ended).toEqual([true, true, true, true]);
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

/**
 * A blue ground behind the words of `content`, which are 6px to a character:
 * how far it goes says what was written. The rule after it is green.
 */
const spoken = (content: string): Served =>
  sheet(
    `.said::before{content:'${content}';display:inline-block;height:40px;font:10px monospace;white-space:pre;color:transparent;background:#00f}.after{height:40px;background:#0a5}`,
  );

test("an escaped quote in a class name begins no string", async ({ page }) => {
  // As Tailwind writes `font-['Inter']` and `content-["x:y"]`. A real string
  // follows the last, which an escaped quote taken for one would run into.
  const { draw } = await openAlone(
    page,
    `<script>document.documentElement.dataset.theme="x"</script><style>div>div{height:40px}.font-\\[\\'Inter\\'\\]{font-family:'Inter'}:root[data-theme="x"] .first{background:#0a5}@media (hover:hover){.second{background:#ff0}}.content-\\[\\"x\\:y\\"\\][data-label=":root"]{background:#f0f}</style><div class="first"></div><div class="second"></div><div class='content-["x:y"]' data-label=":root"></div>`,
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
  // As Tailwind writes `[@media(min-width:1px)]:…`, `[:root_&]:…` and
  // `[&:not(:root)]:…`.
  const { draw } = await openAlone(
    page,
    `<style>div>div{height:40px}@media (min-width:1px){.\\[\\@media\\(min-width\\:1px\\)\\]\\:on{background:#0a5}}:root .\\[\\:root_\\&\\]\\:on{background:#ff0}.\\[\\&\\:not\\(\\:root\\)\\]\\:on:not(:root){background:#f0f}</style><div class="[@media(min-width:1px)]:on"></div><div class="[:root_&]:on"></div><div class="[&:not(:root)]:on"></div>`,
    {},
  );

  expect(await rows(page, await draw("t", "div"))).toEqual([
    "#00aa55",
    "#ffff00",
    "#ff00ff",
  ]);
});

test("a file of another site is never asked for, at whatever path", async ({
  page,
}) => {
  const askedAs: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith(ELSEWHERE))
      askedAs.push(request.resourceType());
  });
  const picked = await colourFile(page, "#0a5");
  await page.route(`${ELSEWHERE}/**`, (route) =>
    route.fulfill({
      contentType: picked.type,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "max-age=600, immutable",
      },
      body: picked.body,
    }),
  );
  // The artifact has a file at the same path.
  const { draw } = await openAlone(
    page,
    `<div style="height:40px;background:url(${ELSEWHERE}/picked.png)"></div>`,
    { "picked.png": picked },
  );

  expect(await draw("t", "div")).toBeNull();
  // The page's own request, and none by the drawing.
  expect(askedAs).toEqual(["image"]);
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

test("where bars take room, what is fixed to the page's foot or cut by a list is drawn in place, and a fixed ground is refused", async ({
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

    // A row that a list cuts off ends at its bar, also in a box shown larger.
    for (const shownAt of [1, 1.5]) {
      const list = await openPage(shown, {
        ...WIDE,
        html: `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div style="transform:scale(${String(shownAt)});transform-origin:0 0"><div data-tid="t" style="margin:40px;width:200px;background:#eee"><div style="overflow:auto;width:180px;height:70px;border:2px solid #bbb"><p style="width:260px;height:30px;margin:0;background:#9cf">One</p><p style="height:90px;margin:0;background:#fc9">Two</p></div></div></div></body></html>`,
      });
      // The first row, and the second under it, both up to where they end.
      expect(
        await read(shown, await list.draw("t", "div"), {
          first: inPicture(150 * shownAt, 10 * shownAt),
          second: inPicture(150 * shownAt, 50 * shownAt),
        }),
      ).toMatchObject({ first: "#99ccff", second: "#ffcc99" });
    }

    // A notes field is as wide as it is for its bar, which it does not show.
    const notes = await openPage(shown, {
      ...WIDE,
      html: `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:40px"><div data-tid="t" style="width:300px;height:80px"><textarea cols="20" rows="3" style="display:block;resize:none;margin:0;border:0;padding:0;background:#ff0"></textarea></div></body></html>`,
    });
    const width = await notes.frame
      .locator("textarea")
      .evaluate((field: HTMLTextAreaElement) => field.offsetWidth);
    expect(
      await read(shown, await notes.draw("t", "div"), {
        nearItsEdge: inPicture(width - 4, 10),
      }),
    ).toMatchObject({ nearItsEdge: "#ffff00" });
  } finally {
    await browser.close();
  }
});

/** Places of the element: down its middle in rows of 40px, and along the first. */
const PLACES: Readonly<Record<string, readonly [number, number]>> = {
  first: [100, 20],
  second: [100, 60],
  third: [100, 100],
  within: [24, 6],
  past: [100, 6],
  edge: [100, 59],
  corner: [14, 14],
  inside: [40, 42],
};

/** An unquoted address whose picture has braces and a rule for its own root. */
const BRACED =
  "data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%2280%22%20height=%2280%22%3E%3Cstyle%3E:root{background:%23d0d}rect{fill:%230a0}%3C/style%3E%3Crect%20width=%2240%22%20height=%2240%22/%3E%3C/svg%3E";

/** Pages, each with the colours at places of its element. */
const AS_SHOWN: Readonly<
  Record<
    string,
    readonly [html: string, colours: Readonly<Record<string, string>>]
  >
> = {
  "an unquoted picture with braces and a rule for its root": [
    `<style>div>div{height:80px;background:url(${BRACED})}</style><div></div>`,
    { first: "#00aa00", second: "#dd00dd", third: BARE },
  ],
  // Nothing may stand beside the page's elements in the image.
  "rules for what stands last, and second": [
    `<style>div>div{height:40px}body:last-child .a{background:#0a5}html>:nth-child(2) .b{background:#ff0}</style><div class="a"></div><div class="b"></div>`,
    { first: "#00aa55", second: "#ffff00", third: BARE },
  ],
  "an important picture of the element's own, and one before it in a rule": [
    `<style>div>div{height:40px}.b::before{content:"";display:block;height:40px;background:url(yellow.png)!important}</style><div style="background:url(still.png)!important"></div><div class="b"></div>`,
    { first: "#00aa55", second: "#ffff00", third: BARE },
  ],
  "a radio group with none chosen": [
    `<input type="radio" name="c" style="display:block;appearance:none;width:200px;height:40px;margin:0;border:0;background:#9cf"><input type="radio" name="c">`,
    { first: "#99ccff" },
  ],
  // What is in a string is left as it is, whatever it looks like.
  "a selector with a :root in a string": [
    `<style>div>div{height:40px}[data-label=":root"]{background:#0a5}</style><div data-label=":root"></div>`,
    { first: "#00aa55" },
  ],
  "a selector with two colons in a string": [
    `<style>div>div{height:40px}[data-label="a::b"]{background:#0a5}</style><div data-label="a::b"></div>`,
    { first: "#00aa55" },
  ],
  "a rule for what is not visited, on a page with no link": [
    `<style>div>p{margin:0;height:40px}p:not(:visited){background:#0a5}</style><p></p>`,
    { first: "#00aa55" },
  ],
  "a list for parts of drawings only": [
    `<style>svg .t,svg .u{fill:#0a5}</style><svg width="200" height="40"><rect class="t" width="100" height="40"/><rect class="u" x="100" width="100" height="40"/></svg>`,
    { within: "#00aa55", first: "#00aa55" },
  ],
  "a reset that names images and drawings": [
    `<style>img,svg{display:block}</style><img src="still.png" width="200" height="40"><svg width="200" height="40"><rect width="200" height="40" fill="#ff0"/></svg>`,
    { first: "#00aa55", second: "#ffff00" },
  ],
  // The canvas fills its content box, whose corner is round within the padding.
  "a canvas with padding and round corners on a ground of its own": [
    `<canvas id="k" width="100" height="60" style="display:block;padding:12px;border-radius:40px;background:#ff0"></canvas><script>const paint=k.getContext("2d");paint.fillStyle="#0a5";paint.fillRect(0,0,100,60);paint.fillStyle="#00f";paint.fillRect(50,0,50,60)</script>`,
    { corner: "#ffff00", inside: "#00aa55" },
  ],
  "a gradient on the root of a page as high as its view": [
    `<style>:root{min-height:100%;background:linear-gradient(#0a5 25%,#ff0 25%)}</style>`,
    { first: "#00aa55", third: "#ffff00" },
  ],
  // What names a drawing under a class cannot reach the one the copy is in.
  "a list for a drawing under a class, and a span": [
    `<style>.bar svg path,.bar span{display:block;height:40px;background:#0a5}</style><div class="bar"><span></span></div>`,
    { first: "#00aa55" },
  ],
  // Read in an image's own line height, the first row would end above 59px.
  "rows of three times the root's line height": [
    `<style>:root{line-height:20px}div>div{height:3rlh;background:#f00}div>div+div{background:#0f0}</style><div></div><div></div>`,
    { first: "#ff0000", edge: "#ff0000", third: "#00ff00" },
  ],
  "a link in a colour of its own": [
    `<a href="#x" style="display:block;font:40px/40px monospace;color:#d0d">${"&#9608;".repeat(8)}</a>`,
    { first: "#dd00dd" },
  ],
  "a linked sheet of the artifact": [
    `<link rel="stylesheet" href="own.css"><div class="a"></div>`,
    { first: "#00aa55", second: BARE },
  ],
  // Read in other letters, its 8 characters would be 20 and reach past 100px.
  "a linked sheet in UTF-8 with letters of more than a byte": [
    `<link rel="stylesheet" href="letters.css"><div class="said"></div><div class="after"></div>`,
    { within: "#0000ff", past: BARE, second: "#00aa55" },
  ],
};

/** The colours at these places, or that there is no picture. */
async function coloursAt(
  page: Page,
  picture: string | null,
  names: readonly string[],
  place: (at: readonly [number, number]) => readonly [number, number],
): Promise<Record<string, unknown> | "no drawing"> {
  if (picture === null) return "no drawing";
  const found = await read(
    page,
    picture,
    Object.fromEntries(names.map((name) => [name, place(PLACES[name])])),
  );
  return Object.fromEntries(names.map((name) => [name, found[name]]));
}

test("the picture of each of these shows what the screen shows", async ({
  page,
}) => {
  const files = await namedFiles(page);
  const drawn: Record<string, unknown> = {};
  for (const [name, [html, colours]] of Object.entries(AS_SHOWN)) {
    const { frame, draw } = await openAlone(page, html, files);
    const names = Object.keys(colours);
    // A background can come after the page has loaded.
    await expect
      .poll(async () => {
        const shot = await frame
          .locator('[data-tid="t"]')
          .screenshot({ scale: "css" });
        const screen = `data:image/png;base64,${shot.toString("base64")}`;
        return coloursAt(page, screen, names, (at) => at);
      }, name)
      .toEqual(colours);
    drawn[name] = await coloursAt(page, await draw("t", "div"), names, (at) =>
      inPicture(...at),
    );
  }

  expect(drawn).toEqual(
    Object.fromEntries(
      Object.entries(AS_SHOWN).map(([name, [, colours]]) => [name, colours]),
    ),
  );
});

test("a file that is not the artifact's own is never asked for again", async ({
  page,
}) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/beside"))
      asked.push(`${request.resourceType()} ${pathname}`);
  });
  const picked = await colourFile(page, "#0a5");
  const square = (fill: string): Served => ({
    type: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="${fill}"/></svg>`,
  });
  // On the artifact's site, as another artifact's files are.
  const others: Others = {
    // One picture where an image is asked for, another for anything else.
    "beside.svg": (accept) =>
      square(accept.includes("image/") ? "#d0d" : "#0a0"),
    "beside.png": () => picked,
    "beside.css": () => sheet("div>div{height:40px;background:#0a5}"),
  };
  const pages: Readonly<Record<string, string>> = {
    "a picture of two at one address": `<img src="beside.svg">`,
    "another artifact's picture": `<div style="height:40px;background:url(../beside.png)"></div>`,
    "another artifact's sheet": `<link rel="stylesheet" href="../beside.css"><div></div>`,
  };
  const drawn: Record<string, boolean> = {};
  for (const [name, html] of Object.entries(pages)) {
    const { draw } = await openSite(
      page,
      {
        html: alone(html),
        kind: "board",
        limit: "unhurried",
        size: { width: 600, height: 420 },
        files: {},
      },
      others,
    );
    drawn[name] = (await draw("t", "div")) !== null;
  }

  expect(drawn).toEqual(
    Object.fromEntries(Object.keys(pages).map((name) => [name, false])),
  );
  // Each page's own request, and none by a drawing.
  expect(asked).toEqual([
    "image /beside.svg",
    "image /beside.png",
    "stylesheet /beside.css",
  ]);
});

// A route cannot answer with a redirect that the browser then follows, and the
// page's policy lets it reach a plain server only if it came from one itself.
test("an own file that sends the board elsewhere is not taken from there", async ({
  page,
}) => {
  const here = await colourFile(page, "#0a5");
  const there = await colourFile(page, "#f00");
  let served = "";
  let isMoved = false;
  const asked: string[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? "";
    if (isMoved) asked.push(path);
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    };
    if (path === "/page.html")
      response.writeHead(200, { "Content-Type": "text/html" }).end(served);
    else if (path === "/here.png" && isMoved)
      response.writeHead(302, { ...headers, Location: "/there.png" }).end();
    else
      response
        .writeHead(200, { ...headers, "Content-Type": "image/png" })
        .end(path === "/there.png" ? there.body : here.body);
  });
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", listening);
  });
  try {
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("the server has no port");
    served = await documentOf(
      page,
      {
        html: alone(`<div style="height:40px;background:url(here.png)"></div>`),
        kind: "board",
        limit: "unhurried",
        size: { width: 600, height: 420 },
        files: {},
      },
      {
        files: { "/here.png": Buffer.byteLength(here.body) },
        scheme: "http:",
      },
    );
    const { draw } = await frameAt(
      page,
      `http://127.0.0.1:${String(address.port)}/page.html`,
      { width: 600, height: 420 },
    );
    isMoved = true;

    expect(await draw("t", "div")).toBeNull();
    // Asked for at both tries, and not followed.
    expect(asked).toEqual(["/here.png", "/here.png"]);
  } finally {
    server.close();
  }
});

test("an own file is known at the desktop's address and at a phone's, another mount's is not", async ({
  page,
}) => {
  const picked = await colourFile(page, "#0a5");
  // Where each serves the artifact's tree: the mount, and then another one.
  const shells = {
    desktop: [
      "https://artifact-mine.traycer-artifact.invalid/m/abc123",
      "https://artifact-mine.traycer-artifact.invalid/m/def456",
    ],
    phone: [
      "https://artifact-mine--abc123.traycer-artifact.invalid",
      "https://artifact-mine--def456.traycer-artifact.invalid",
    ],
  };
  // The artifact's folder begins like the desktop's way to name a mount.
  const folder = "/m/report";
  let served = "";
  const askedOfAnother: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("def456"))
      askedOfAnother.push(request.resourceType());
  });
  await page.route(
    /^https:\/\/artifact-mine[^/]*\.traycer-artifact\.invalid\//,
    (route) =>
      route.fulfill({
        headers: { "Access-Control-Allow-Origin": "*" },
        ...(route.request().url().endsWith("/page.html")
          ? { contentType: "text/html; charset=utf-8", body: served }
          : { contentType: picked.type, body: picked.body }),
      }),
  );
  const drawn: Record<string, Record<string, boolean>> = {};
  for (const [shell, [mounted, another]] of Object.entries(shells)) {
    drawn[shell] = {};
    for (const [whose, source] of [
      ["own", "own.png"],
      ["another's", `${another}${folder}/own.png`],
    ]) {
      served = await documentOf(
        page,
        {
          html: alone(`<img src="${source}">`),
          kind: "board",
          limit: "unhurried",
          size: { width: 600, height: 420 },
          files: {},
        },
        {
          files: { [`${folder}/own.png`]: Buffer.byteLength(picked.body) },
          scheme: "https:",
        },
      );
      const { draw } = await frameAt(page, `${mounted}${folder}/page.html`, {
        width: 600,
        height: 420,
      });
      drawn[shell][whose] = (await draw("t", "div")) !== null;
    }
  }

  expect(drawn).toEqual({
    desktop: { own: true, "another's": false },
    phone: { own: true, "another's": false },
  });
  expect(askedOfAnother).toEqual(["image", "image"]);
});

/** Counts in the body's `data-reads` what is read of the page's own canvases. */
const COUNT_READS = `<script>
for (const name of ["toDataURL", "toBlob"]) {
  const read = HTMLCanvasElement.prototype[name];
  HTMLCanvasElement.prototype[name] = function (...given) {
    if (this.isConnected)
      document.body.dataset.reads = Number(document.body.dataset.reads ?? 0) + 1;
    return read.apply(this, given);
  };
}
</script>`;

/** Canvases of these sizes in rows of 40px, painted but for their right quarter. */
const painted = (
  ...canvases: readonly (readonly [number, number, string])[]
): string =>
  canvases
    .map(
      ([width, height, colour], id) =>
        `<canvas id="c${String(id)}" width="${String(width)}" height="${String(height)}" style="display:block;width:200px;height:40px"></canvas><script>{const paint=c${String(id)}.getContext("2d");paint.fillStyle="${colour}";paint.fillRect(0,0,${String(width * 0.75)},${String(height)})}</script>`,
    )
    .join("");

/** Three canvases, the last of so many rows of pixels. */
const threeCharts = (last: number): string =>
  painted([2400, 400, "#0a5"], [2400, 400, "#ff0"], [2400, last, "#f0f"]);

test("canvases of 2400 by 1200 pixels together are drawn, and one out of the picture counts for nothing", async ({
  page,
}) => {
  const at = await openAlone(page, threeCharts(400), {});
  expect(await rows(page, await at.draw("t", "div"))).toEqual([
    "#00aa55",
    "#ffff00",
    "#ff00ff",
  ]);

  const below = await openAlone(
    page,
    `<canvas width="2400" height="1201" style="position:absolute;top:900px;width:200px;height:100px"></canvas>`,
    {},
  );
  expect(await below.draw("t", "div")).not.toBeNull();
});

test("canvases past that are refused before any is read", async ({ page }) => {
  const past: Readonly<Record<string, string>> = {
    // By one row of pixels, which only the three together pass.
    "three together": threeCharts(401),
    "one of 3840 by 2160": noise(3840, 2160),
  };
  const found: Record<string, unknown> = {};
  for (const [name, html] of Object.entries(past)) {
    const { frame, draw } = await openAlone(page, `${COUNT_READS}${html}`, {});
    found[name] = {
      drawn: (await draw("t", "div")) !== null,
      reads: await frame.locator("body").getAttribute("data-reads"),
    };
  }

  expect(found).toEqual({
    "three together": { drawn: false, reads: null },
    "one of 3840 by 2160": { drawn: false, reads: null },
  });
});

test("a canvas whose file is too heavy gets no drawing, and is read once", async ({
  page,
}) => {
  const { frame, draw } = await openAlone(
    page,
    `${COUNT_READS}${noise(1000, 800)}`,
    {},
  );

  expect(await draw("t", "div")).toBeNull();
  // Tried with the page around it and without: one file serves both.
  await expect(frame.locator("body")).toHaveAttribute("data-reads", "1");
});

// `toBlob` answers in a page's next idle moment, which can be long after the
// drawing's limit: here it never does.
const CHART = `<script>HTMLCanvasElement.prototype.toBlob = () => {};</script>${painted([1200, 600, "#0a5"])}`;

/** A board with the chart, whose drawing can take its time. */
const openChart = (page: Page, more: string): Promise<OpenPage> =>
  openPage(page, {
    html: alone(`${CHART}${more}`),
    kind: "board",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });

test("a chart is drawn each time it is asked for", async ({ page }) => {
  const { draw } = await openChart(page, "");

  for (let time = 0; time < 10; time += 1)
    expect((await rows(page, await draw("t", "div")))[0]).toBe("#00aa55");
});

test("a chart far down a scrolled page is drawn", async ({ page }) => {
  const { frame, draw } = await openChart(page, styled("margin-top:700px"));
  await scrollToElement(frame);

  expect((await rows(page, await draw("t", "div")))[0]).toBe("#00aa55");
});

/**
 * A page whose card turns from green with a yellow part before it to red with a
 * blue one as the page's own `fetch` gets the answer for this file, before the
 * answer is handed over.
 */
const changingWith = (file: string): string =>
  `<link rel="stylesheet" href="rows.css"><style id="rules">#card::before{content:"";display:block;width:100px;height:40px;background:#ff0}</style><div id="card" style="background:#0a5"></div><div style="background:url(picture.png)"></div><script>const fetched=window.fetch.bind(window);window.fetch=async(address,options)=>{const answer=await fetched(address,options);if(String(address).endsWith("/${file}")){card.style.background="#f00";rules.sheet.cssRules[0].style.background="#00f"}return answer}</script>`;

/** The two parts of the card in the picture drawn while it changed. */
async function drawnWhileChanging(
  page: Page,
  file: "rows.css" | "picture.png",
): Promise<Record<string, unknown>> {
  const { frame, draw } = await openAlone(page, changingWith(file), {
    "rows.css": sheet("div>div{height:40px}"),
    "picture.png": await colourFile(page, "#f0f"),
  });
  const picture = await draw("t", "div");
  // The page did change meanwhile.
  await expect(frame.locator("#card")).toHaveCSS(
    "background-color",
    "rgb(255, 0, 0)",
  );
  return read(page, picture, {
    before: inPicture(50, 20),
    card: inPicture(150, 20),
  });
}

const AS_IT_WAS = {
  size: size(200 + 2 * MARGIN, 120 + 2 * MARGIN),
  before: "#ffff00",
  card: "#00aa55",
};

test("a page that changes while its sheet is read is drawn as it was or as it is, never both", async ({
  page,
}) => {
  const drawn = await drawnWhileChanging(page, "rows.css");

  expect([
    AS_IT_WAS,
    { ...AS_IT_WAS, before: "#0000ff", card: "#ff0000" },
  ]).toContainEqual(drawn);
});

test("a page that changes while a picture file is read is drawn as it was", async ({
  page,
}) => {
  expect(await drawnWhileChanging(page, "picture.png")).toEqual(AS_IT_WAS);
});

// One with two dashes is none in XML, and one that a script made can say its end.
test("a comment is not in the picture, whatever it says", async ({ page }) => {
  const { draw } = await openAlone(
    page,
    `<div style="height:40px;background:#0a5"></div><!-- two -- dashes --><template><!-- two -- dashes --></template><script>document.querySelector("[data-tid]").append(document.createComment("--><p style='height:40px;margin:0;background:#f00'></p><!--"))</script>`,
    {},
  );

  expect(await rows(page, await draw("t", "div"))).toEqual([
    "#00aa55",
    BARE,
    BARE,
  ]);
});

// What no script can ask a page for is noted as the page makes it, which can be
// after a drawing has begun.
for (const [what, script] of [
  [
    "a closed shadow",
    `card.attachShadow({mode:"closed"}).innerHTML="<p style='height:40px;margin:0;background:#f00'></p>"`,
  ],
  [
    "a property of its own",
    `CSS.registerProperty({name:"--late",syntax:"<color>",inherits:false,initialValue:"#f00"})`,
  ],
] as const)
  test(`a page that makes ${what} while a picture file is read gets no drawing`, async ({
    page,
  }) => {
    const { frame, draw } = await openAlone(
      page,
      `<div id="card" style="height:40px;background:var(--late,#0a5)"></div><div style="height:40px;background:url(picture.png)"></div><script>const fetched=window.fetch.bind(window);window.fetch=async(address,options)=>{const answer=await fetched(address,options);if(String(address).endsWith("/picture.png")&&!document.body.dataset.made){document.body.dataset.made="";${script}}return answer}</script>`,
      { "picture.png": await colourFile(page, "#f0f") },
    );

    expect(await draw("t", "div")).toBeNull();
    // It did make it, and not before.
    await expect(frame.locator("body")).toHaveAttribute("data-made", "");
  });

test("a page with a content policy of its own has no file written into its picture", async ({
  page,
}) => {
  const files = { "picture.png": await colourFile(page, "#0a5") };
  const openPolicied = (body: string): Promise<OpenPage> =>
    openPage(page, {
      html: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="img-src data:"></head><body><div data-tid="t" style="margin:40px;width:200px;height:120px">${body}</div></body></html>`,
      kind: "board",
      limit: "unhurried",
      size: { width: 600, height: 420 },
      files,
    });

  const named = await openPolicied(
    `<div style="height:40px;background:url(picture.png)"></div>`,
  );
  // The policy holds: the page itself is not shown the file.
  expect(
    await named.frame.locator("body").evaluate(() => {
      const image = new Image();
      image.src = "picture.png";
      return image.decode().then(
        () => "shown",
        () => "blocked",
      );
    }),
  ).toBe("blocked");
  expect(await named.draw("t", "div")).toBeNull();

  const none = await openPolicied(
    `<div style="height:40px;background:#0a5"></div>`,
  );
  expect(await rows(page, await none.draw("t", "div"))).toEqual([
    "#00aa55",
    BARE,
    BARE,
  ]);
});

/**
 * A page longer than its view, with a footer that the page itself places at the
 * foot of its first view. A copy that is moved would have it elsewhere.
 */
const footed = (margin: string, place: string): string =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"><div data-tid="t" style="margin:${margin};width:200px;height:120px;background:#0a5"></div><footer style="position:absolute;${place};left:40px;width:200px;height:60px;background:#f00"></footer></body></html>`;
const FOOTED = {
  kind: "page",
  limit: "unhurried",
  size: { width: 600, height: 420 },
  files: {},
} as const;

test("a footer at the foot of the first view is not drawn over an element far down the page", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    ...FOOTED,
    html: footed("700px 40px 40px", "bottom:0"),
  });
  await scrollToElement(frame);

  expect(
    await read(page, await draw("t", "div"), {
      foot: inPicture(100, 110),
      below: inPicture(100, 135),
    }),
  ).toEqual({
    size: size(200 + 2 * MARGIN, 120 + 2 * MARGIN),
    foot: "#00aa55",
    below: BARE,
  });
});

test("a scrolled page with such a footer over the element gets no picture", async ({
  page,
}) => {
  const drawn: Record<string, boolean> = {};
  for (const place of ["bottom:0", "top:100%;margin-top:-60px"]) {
    // Its last 60px lie under the footer.
    const { frame, draw } = await openPage(page, {
      ...FOOTED,
      html: footed("300px 40px 440px", place),
    });
    expect(
      await frame.locator("body").evaluate(() => {
        window.scrollTo(0, 100);
        return window.scrollY;
      }),
    ).toBe(100);
    drawn[place] = (await draw("t", "div")) !== null;
  }

  expect(drawn).toEqual({
    "bottom:0": false,
    "top:100%;margin-top:-60px": false,
  });
});

test("the colour of a root as high as its view is under an element far down the page", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: `<!doctype html><html><head><meta charset="utf-8"><style>:root{height:100%;background:#0a5}body{margin:40px}</style></head><body><div data-tid="t" style="margin-top:700px;width:200px;height:120px"></div></body></html>`,
    kind: "page",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files: {},
  });
  await scrollToElement(frame);
  const picture = await draw("t", "div");
  const box = await frame.locator('[data-tid="t"]').boundingBox();
  if (box === null) throw new Error("the element has no box");
  const screen = await page.screenshot({
    scale: "css",
    clip: {
      x: box.x - MARGIN,
      y: box.y - MARGIN,
      width: box.width + 2 * MARGIN,
      height: box.height + 2 * MARGIN,
    },
  });

  const ground = { around: "#00aa55", within: "#00aa55" };
  expect(
    await read(page, `data:image/png;base64,${screen.toString("base64")}`, {
      around: [10, 10],
      within: [120, 80],
    }),
  ).toMatchObject(ground);
  expect(
    await read(page, picture, {
      around: inPicture(-10, -10),
      within: inPicture(100, 60),
    }),
  ).toMatchObject(ground);
});

/** Scrolls the framed page down to here. */
async function scrollDownTo(frame: FrameLocator, top: number): Promise<void> {
  expect(
    await frame.locator("body").evaluate((_body, wanted) => {
      window.scrollTo(0, wanted);
      return window.scrollY;
    }, top),
  ).toBe(top);
}

/** A page with nothing around its body, framed 600 by 420. */
const openBare = (
  page: Page,
  html: string,
  files: Readonly<Record<string, Served>>,
): Promise<OpenPage> =>
  openPage(page, {
    html: `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${html}</body></html>`,
    kind: "page",
    limit: "unhurried",
    size: { width: 600, height: 420 },
    files,
  });

test("of an element its page's view cuts off, the picture has the part that shows and no more", async ({
  page,
}) => {
  // A cell of three lines above another row, cut in its second line.
  const cell = await openBare(
    page,
    `<div style="height:600px"></div><table style="margin-left:40px;width:200px;border-collapse:collapse"><tr><td data-tid="t" style="padding:0"><div style="height:40px;background:#f00"></div><div style="height:40px;background:#0f0"></div><div style="height:40px;background:#00f"></div></td></tr><tr><td style="height:40px;padding:0;background:#ff0"></td></tr></table><div style="height:600px"></div>`,
    {},
  );
  await scrollDownTo(cell.frame, 240);
  expect(
    await screenAndPicture(
      page,
      await cell.draw("t", "td"),
      { x: 20, y: 340, width: 240, height: 80 },
      { firstLine: [100, 30], secondLine: [100, 70] },
    ),
  ).toEqual({
    screen: { firstLine: "#ff0000", secondLine: "#00ff00" },
    picture: {
      size: size(240, 80),
      firstLine: "#ff0000",
      secondLine: "#00ff00",
    },
  });

  // A card of 600px in a view of 420px, with a part that tells where it stands.
  const card = await openBare(
    page,
    `<div style="height:300px"></div><div data-tid="t" style="margin-left:40px;width:200px;height:600px;background:linear-gradient(#f00 300px,#0f0 300px)"><div style="position:relative;top:200px;height:20px"></div></div><div style="height:300px"></div>`,
    {},
  );
  await scrollDownTo(card.frame, 390);
  expect(
    await screenAndPicture(
      page,
      await card.draw("t", "div"),
      { x: 20, y: 0, width: 240, height: 420 },
      { high: [100, 10], low: [100, 400] },
    ),
  ).toEqual({
    screen: { high: "#ff0000", low: "#00ff00" },
    picture: { size: size(240, 420), high: "#ff0000", low: "#00ff00" },
  });

  // A card half past the view's side.
  const side = await openBare(
    page,
    `<div data-tid="t" style="margin:40px 0 0 500px;width:200px;height:120px;background:linear-gradient(90deg,#00f 100px,#f0f 100px)"></div>`,
    {},
  );
  expect(
    await screenAndPicture(
      page,
      await side.draw("t", "div"),
      { x: 480, y: 20, width: 120, height: 160 },
      { within: [70, 80], atTheEdge: [119, 80] },
    ),
  ).toEqual({
    screen: { within: "#0000ff", atTheEdge: "#0000ff" },
    picture: {
      size: size(120, 160),
      within: "#0000ff",
      atTheEdge: "#0000ff",
    },
  });
});

test("a header stuck over the picked card is never left out of its picture", async ({
  page,
}) => {
  const { frame, draw } = await openBare(
    page,
    `<div style="position:sticky;top:0;height:40px;background:#f00"></div><div style="height:300px"></div><div data-tid="t" style="margin-left:40px;width:200px;height:120px;background:#0a5"></div><div style="height:600px"></div>`,
    {},
  );
  // The card's first 20px are under the header.
  await scrollDownTo(frame, 320);

  const picture = await draw("t", "div");

  expect(["refused", "#ff0000"]).toContain(
    picture === null
      ? "refused"
      : (await read(page, picture, { top: inPicture(100, 10) })).top,
  );
});

test("a bar fixed at the view's foot, with its logo, is drawn over the card it covers", async ({
  page,
}) => {
  const { frame, draw } = await openBare(
    page,
    `<div style="height:600px"></div><div data-tid="t" style="margin-left:40px;width:200px;height:120px;background:#0a5"></div><div style="height:600px"></div><div style="position:fixed;bottom:0;left:0;right:0;height:50px;background:#333"><img src="logo.png" style="position:absolute;left:100px;top:10px;width:30px;height:30px"></div>`,
    { "logo.png": await colourFile(page, "#ff0") },
  );
  // The view's foot cuts the card, and the bar covers most of what is left.
  await scrollDownTo(frame, 250);

  const colours = { card: "#00aa55", bar: "#333333", logo: "#ffff00" };
  expect(
    await screenAndPicture(
      page,
      await draw("t", "div"),
      { x: 20, y: 330, width: 240, height: 90 },
      { card: [100, 30], bar: [30, 60], logo: [95, 60] },
    ),
  ).toEqual({
    screen: colours,
    picture: { size: size(240, 90), ...colours },
  });
});

test("a shadow that an image beside casts into the picture is in it", async ({
  page,
}) => {
  const shadow = "filter:drop-shadow(-60px 0 0 #f00)";
  const placed =
    "position:absolute;left:340px;top:140px;width:40px;height:40px";
  // The image is out of the picture, and its shadow within the card.
  const casters = {
    "of the image": `<img src="still.png" style="${placed};${shadow}">`,
    "of a box around it": `<div style="${shadow}"><img src="still.png" style="${placed}"></div>`,
  };
  const found: Record<string, unknown> = {};
  for (const [name, caster] of Object.entries(casters)) {
    const { draw } = await openBare(
      page,
      `<div data-tid="t" style="position:absolute;left:100px;top:100px;width:200px;height:120px;background:#0a5"></div>${caster}`,
      { "still.png": await colourFile(page, "#0a5") },
    );
    found[name] = await screenAndPicture(
      page,
      await draw("t", "div"),
      { x: 80, y: 80, width: 240, height: 160 },
      { shadow: [210, 80], card: [70, 80] },
    );
  }

  const colours = { shadow: "#ff0000", card: "#00aa55" };
  const asShown = {
    screen: colours,
    picture: { size: size(240, 160), ...colours },
  };
  expect(found).toEqual({
    "of the image": asShown,
    "of a box around it": asShown,
  });
});

test("on a scrolled page, what the page places from its foot gets no picture, and what a box places is drawn", async ({
  page,
}) => {
  const svg = `<svg style="position:absolute;bottom:0;left:40px" width="200" height="60"><rect width="200" height="60" fill="#f00"/></svg>`;
  const part = `::after{content:"";position:absolute;bottom:0;left:40px;width:200px;height:60px;background:#f00}`;
  const placers: Readonly<Record<string, { style: string; held: string }>> = {
    "an svg placed by the page": { style: "", held: svg },
    "a part of the body placed by the page": { style: `body${part}`, held: "" },
    "an svg placed by a box": { style: ".box{position:relative}", held: svg },
    "a part of a box placed by it": {
      style: `.box{position:relative}.box${part}`,
      held: "",
    },
  };
  const found: Record<string, unknown> = {};
  for (const [name, { style, held }] of Object.entries(placers)) {
    // The card's last 60px are where each of them lies.
    const { frame, draw } = await openBare(
      page,
      `<style>${style}</style><div style="height:300px"></div><div class="box">${held}<div data-tid="t" style="margin-left:40px;width:200px;height:120px;background:#0a5"></div></div><div style="height:440px"></div>`,
      {},
    );
    await scrollDownTo(frame, 100);
    const picture = await draw("t", "div");
    found[name] =
      picture === null
        ? "refused"
        : await screenAndPicture(
            page,
            picture,
            { x: 20, y: 180, width: 240, height: 160 },
            { foot: [100, 110], card: [100, 40] },
          );
  }

  const colours = { foot: "#ff0000", card: "#00aa55" };
  const asShown = {
    screen: colours,
    picture: { size: size(240, 160), ...colours },
  };
  expect(found).toEqual({
    "an svg placed by the page": "refused",
    "a part of the body placed by the page": "refused",
    "an svg placed by a box": asShown,
    "a part of a box placed by it": asShown,
  });
});

test("a chart's part out of the page's view gets no picture, and one in view does, but none in a tall chart that the view cuts at both ends", async ({
  page,
}) => {
  // 600px of chart in a view of 420px: the view cuts off its foot, its head, or
  // both, where nothing tells where the copy has it.
  const { frame, draw } = await openBare(
    page,
    `<div style="height:1000px"></div><svg style="position:absolute;left:40px;top:100px" width="400" height="600"><text data-tid="above" x="10" y="0">January</text><text data-tid="within" x="10" y="200">February</text><text data-tid="below" x="10" y="0">March</text><line data-tid="axis" x1="0" y1="250" x2="400" y2="250" stroke="#f00" stroke-width="2"/></svg>`,
    {},
  );
  const answer = async (tid: string): Promise<string> =>
    (await draw(tid, "text")) === null ? "refused" : "drawn";
  /** Moves a label so that this edge of it is there in the view. */
  const moveLabel = (
    tid: string,
    edge: "top" | "bottom",
    at: number,
  ): Promise<void> =>
    frame.locator(`[data-tid="${tid}"]`).evaluate(
      (label, wanted) => {
        const off = wanted.at - label.getBoundingClientRect()[wanted.edge];
        label.setAttribute("y", String(Number(label.getAttribute("y")) + off));
      },
      { edge, at },
    );

  await scrollDownTo(frame, 50);
  await moveLabel("below", "top", 425);
  expect({
    below: await answer("below"),
    within: await answer("within"),
  }).toEqual({ below: "refused", within: "drawn" });
  // A line has no height of its own. Its picture is its length and the margin.
  expect(
    await read(page, await draw("axis", "line"), { line: inPicture(200, 0) }),
  ).toEqual({ size: size(440, 40), line: "#ff0000" });

  await scrollDownTo(frame, 280);
  await moveLabel("above", "bottom", -5);
  expect({
    above: await answer("above"),
    within: await answer("within"),
  }).toEqual({ above: "refused", within: "drawn" });

  await scrollDownTo(frame, 200);
  expect(await answer("within")).toBe("refused");
});

test("the glow that a wide blur casts into the picture is in it", async ({
  page,
}) => {
  const { draw } = await openBare(
    page,
    // The image starts 115px past the picture, and the card lets its glow through.
    `<style>body{background:#fff}</style><img src="red.png" style="position:absolute;left:375px;top:10px;width:200px;height:400px;filter:blur(100px)"><div data-tid="t" style="position:absolute;left:40px;top:150px;width:200px;height:120px;background:rgba(0,0,255,0.2)"></div>`,
    { "red.png": await colourFile(page, "#f00") },
  );

  const found = await screenAndPicture(
    page,
    await draw("t", "div"),
    { x: 20, y: 130, width: 240, height: 160 },
    { onTheCard: [210, 80], besideIt: [235, 80] },
  );

  // The glow shows on the screen: without it these would be blue and white.
  expect(apartBy(found.screen.besideIt, "#ffffff")).toBeGreaterThan(15);
  expect(found.picture.size).toEqual(size(240, 160));
  for (const place of ["onTheCard", "besideIt"])
    expect(
      apartBy(found.picture[place], found.screen[place]),
    ).toBeLessThanOrEqual(3);
});

test("a line under rows that a picture makes taller gets no picture, and one under a few is drawn", async ({
  page,
}) => {
  // A screen of two pixels to one keeps a border of half a pixel, and a picture
  // makes it a whole one: its rows are half a pixel taller, whatever the font.
  const card = (rows: number): Promise<OpenPage> =>
    openPage(page, {
      html: `<!doctype html><html><head><meta charset="utf-8"><style>table{border-collapse:collapse}td{padding:4px 6px;border-bottom:0.5px solid #999}i{display:block;width:40px;height:22px;border-radius:9px;background:#07c}</style></head><body style="margin:0"><div data-tid="t" style="height:665px;overflow:hidden;padding:32px 12px 0;width:300px"><table>${"<tr><td><i></i></td></tr>".repeat(rows)}</table><div>Total: ${String(rows)} rows</div></div></body></html>`,
      kind: "page",
      limit: "unhurried",
      size: { width: 600, height: 720 },
      files: {},
    });

  const long = await card(20);
  expect(
    await long.frame
      .locator("td")
      .first()
      .evaluate((cell) => getComputedStyle(cell).borderBottomWidth),
    "this screen does not keep a border of half a pixel, so no row can drift here",
  ).toBe("0.5px");
  // 20 rows put the total 10px too low, and 3 rows 1.5px.
  expect(await long.draw("t", "div")).toBeNull();
  const short = await card(3);
  expect(await short.draw("t", "div")).not.toBeNull();
});

/**
 * A script that registers a property, which is not there in the copy: what uses
 * it lands elsewhere there. No rule of the page sets it.
 */
/**
 * Gives the copy these variables and not the page, on the root of the image as
 * it is written out. By them a rule that reads one, with what the page is to
 * have as its fallback, lays the copy out otherwise. Once in a page.
 */
const copyHas = (variables: string): string =>
  `<script>const write=XMLSerializer.prototype.serializeToString;XMLSerializer.prototype.serializeToString=function(node){return write.call(this,node).replace("<svg",'<svg style="${variables}"')}</script>`;

/** A page, by name, with where it is scrolled to and the tag of its element `t`. */
type Asked = readonly [
  name: string,
  tagName: string,
  scrolledTo: number,
  html: string,
];

/** Whether each page's element gets a picture, by the page's name. */
async function answersFor(
  page: Page,
  pages: readonly Asked[],
): Promise<Record<string, string>> {
  const answers: Record<string, string> = {};
  for (const [name, tagName, scrolledTo, html] of pages) {
    const { frame, draw } = await openBare(page, html, {});
    await scrollDownTo(frame, scrolledTo);
    answers[name] = (await draw("t", tagName)) === null ? "refused" : "drawn";
  }
  return answers;
}

/** A margin of 40 px on the page, and of 77 in a copy that has `--off`. */
const MOVED = "margin-left:var(--off,40px);";
const OVER = "position:absolute;inset:0;";

const layer = (style: string): string =>
  `<i style="${OVER}background:#cde;${style}"></i>`;

/** A card of a badge, moved in the copy unless not, and what comes after it. */
const stack = (style: string, layers: string): string =>
  `${copyHas("--off:77px")}<div data-tid="t" style="position:relative;margin:40px;width:300px;height:120px;background:#eee"><b style="position:absolute;left:20px;top:20px;width:60px;height:24px;background:#ed1837;${style}">Paid</b>${layers}</div>`;

test("an element that stands elsewhere in the copy than on the page gets no picture, also where the picture's edge or the view's would hide it", async ({
  page,
}) => {
  const above = `${copyHas("--above:0px")}<div style="height:var(--above,40px)"></div>`;
  const box = (width: string): string =>
    `<div data-tid="t" style="width:${width};margin:40px auto;height:80px;background:#07c"></div>`;
  const lines = "a line of code\n".repeat(60);
  const rows = '<p style="margin:0;height:30px">A row</p>'.repeat(40);
  const pages: readonly Asked[] = [
    [
      "a box wider to both sides",
      "div",
      0,
      `${copyHas("--width:77px")}${box("var(--width,40px)")}`,
    ],
    [
      "a part wider to one side",
      "div",
      0,
      `${copyHas("--indent:0px")}<div data-tid="t" style="margin:40px;width:300px;background:#eee"><div style="margin-left:var(--indent,40px);height:40px;background:#07c"></div></div>`,
    ],
    [
      "a bar of a chart that stands higher",
      "rect",
      0,
      `${above}<svg width="300" height="200" style="display:block"><rect width="300" height="200" fill="#eee"/><rect data-tid="t" x="100" y="80" width="40" height="60" fill="#c40"/></svg>`,
    ],
    [
      "code cut at both ends, higher",
      "pre",
      300,
      `${above}<pre data-tid="t" style="margin:0;background:#eee">${lines}</pre>`,
    ],
    [
      "a part narrower in the copy",
      "div",
      0,
      `${copyHas("--width:40px")}<div data-tid="t" style="margin:40px;width:300px;background:#eee"><b style="display:block;margin:0 auto;width:var(--width,100px);height:40px;background:#ed1837"></b></div>`,
    ],
    [
      "a part lower in the copy",
      "div",
      0,
      `${copyHas("--height:30px")}<div data-tid="t" style="display:flex;align-items:center;margin:40px;width:300px;height:80px;background:#eee"><b style="width:60px;height:var(--height,60px);background:#ed1837"></b></div>`,
    ],
    ["the box in its place", "div", 0, box("40px")],
    [
      "an element that fills the view",
      "div",
      0,
      '<div data-tid="t" style="height:420px;background:#eee"></div>',
    ],
    [
      "a card with rows, cut at both ends",
      "div",
      300,
      `<div data-tid="t" style="background:#eee">${rows}</div>`,
    ],
  ];

  expect(await answersFor(page, pages)).toEqual({
    "a box wider to both sides": "refused",
    "a part wider to one side": "refused",
    "a bar of a chart that stands higher": "refused",
    "a part narrower in the copy": "refused",
    "a part lower in the copy": "refused",
    "code cut at both ends, higher": "refused",
    "the box in its place": "drawn",
    "an element that fills the view": "drawn",
    "a card with rows, cut at both ends": "drawn",
  });
});

test("a part that the copy does not show, or a picked shape that moved in its drawing, refuses the picture, and parts that are only hard to look for do not", async ({
  page,
}) => {
  const card = (inner: string): string =>
    `<div data-tid="t" style="margin:40px;width:300px;position:relative;background:#eee">${inner}</div>`;
  const chart = (inner: string, style: string): string =>
    `<svg width="390" height="165" viewBox="0 0 390 165" style="display:block;margin:60px 0 0 50px;${style}"><rect width="390" height="165" fill="#eee"/>${inner}</svg>`;
  const dot =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8DAwMDAxAADCBYAFQYCAS0n2mEAAAAASUVORK5CYII=";
  const badge = `${copyHas("--badge:415px")}<div data-tid="t" style="position:relative;margin:60px 0 0 50px;width:300px;height:145px;background:#eee;overflow:hidden"><div style="position:absolute;left:var(--badge,40px);top:30px;width:82px;height:39px;background:#ed1837">Paid</div><div style="position:absolute;left:190px;top:45px;width:82px;height:45px;background:#047b51">Balance</div></div>`;
  const bar = `${copyHas("--bar:300px")}${chart('<rect data-tid="t" x="80" y="55" width="56" height="64" fill="#ed1837" style="x:var(--bar,40px)"/>', "")}`;
  const rail = (style: string): string =>
    card(
      `<p>Text</p><i style="display:block;width:80px;height:3px;background:#07c;${style}"></i>`,
    );
  // The chart goes there after the page was read.
  const intoGrey = `<section style="filter:grayscale(1)"></section><script>const decode=HTMLImageElement.prototype.decode;HTMLImageElement.prototype.decode=async function(){await decode.call(this);document.querySelector("section").append(document.querySelector("svg"))}</script>`;
  /** A card whose foot is under the view's, with a badge as its only part. */
  const low = (copy: string): string =>
    `${copy === "" ? "" : copyHas(copy)}<div data-tid="t" style="position:absolute;left:40px;top:300px;width:300px;height:200px;background:#eee"><b style="position:absolute;left:20px;top:100px;width:60px;height:40px;background:#ed1837;margin-left:var(--aside,0px);margin-top:var(--down,0px)">Paid</b></div>`;
  /** A card of so many parts, each a square of 6px. */
  const many = (parts: number): string =>
    `<div data-tid="t" style="margin:40px;width:300px;line-height:0;background:#eee">${'<i style="display:inline-block;width:6px;height:6px;background:#07c"></i>'.repeat(parts)}</div>`;
  /** A word in a box that cuts it, lower than its letters. */
  const cut = (height: number): string =>
    card(
      `<div style="width:60px;height:${height}px;overflow:hidden;font:30px/${height}px monospace"><b>word</b></div>`,
    );
  const pages: readonly Asked[] = [
    ["a badge across the view's foot, aside", "div", 0, low("--aside:37px")],
    ["a badge across the view's foot, lower", "div", 0, low("--down:15px")],
    ["a badge across the view's foot", "div", 0, low("")],
    [
      "a part that goes on past both sides of the view",
      "div",
      0,
      '<div data-tid="t" style="position:relative;margin:40px 0;height:100px;background:#eee"><i style="position:absolute;left:-50px;top:20px;width:700px;height:30px;background:#07c"></i></div>',
    ],
    ["a word that goes on past both ends of its box", "div", 0, cut(18)],
    ["a word a little taller than its box", "div", 0, cut(30)],
    ["more parts than can be told apart", "div", 0, many(1025)],
    ["as many parts as can be told apart", "div", 0, many(1024)],
    [
      // Past the card, the check finds it where it stands.
      "a badge out of its card's corner",
      "div",
      0,
      card(
        '<p>Text</p><b style="position:absolute;right:-8px;top:-8px;width:40px;height:20px;background:#ed1837">9</b>',
      ),
    ],
    ["a badge gone out of its card", "div", 0, badge],
    ["a bar moved inside its chart", "rect", 0, bar],
    [
      "a bar moved in its chart, which then goes into a grey section",
      "rect",
      0,
      `${bar}${intoGrey}`,
    ],
    [
      "a badge over its backing by z-index, moved",
      "div",
      0,
      stack(`${MOVED}z-index:2`, layer("z-index:1")),
    ],
    [
      "a rail of 3 px, moved",
      "div",
      0,
      `${copyHas("--off:77px")}${rail(MOVED)}`,
    ],
    ["a rail of 3 px", "div", 0, rail("")],
    [
      "a table with columns of their own",
      "div",
      0,
      card(
        '<table style="width:100%"><colgroup><col style="width:30%"><col></colgroup><tr><td>a</td><td>b</td></tr><tr><td><b>c</b></td><td>d</td></tr></table>',
      ),
    ],
    [
      "a part wholly under another",
      "div",
      0,
      card(
        '<p>Under</p><div style="position:absolute;inset:0;background:#0008"></div>',
      ),
    ],
    [
      // It lies over its own colour, and the outline of its box over its outline.
      "a picture that fills its box",
      "div",
      0,
      `<div data-tid="t" style="margin:40px;width:300px;height:120px"><img src="${dot}" style="display:block;width:100%;height:100%"></div>`,
    ],
    [
      "parts cut by a box around them",
      "div",
      0,
      card(
        '<div style="height:20px;overflow:hidden"><p style="margin:0">One</p><p style="margin:0">Two</p><p style="margin:0">Three</p></div><p style="margin:60px 0 0">Below</p>',
      ),
    ],
    [
      // A box in a line of text has no inside, so it cuts nothing off.
      "a part moved in a line of text that says it cuts",
      "div",
      0,
      `${copyHas("--off:37px")}${card('<span style="overflow:hidden"><b style="display:inline-block;margin-left:var(--off,0px);width:40px;height:20px;background:#ed1837"></b></span>')}`,
    ],
    [
      // What shows of a list begins inside its borders.
      "a list with a thick border, cut at its foot",
      "div",
      0,
      card(
        '<div style="overflow:auto;width:150px;height:80px;border:20px solid #bbb"><p style="height:100px;margin:0;background:#9cf">One</p></div>',
      ),
    ],
    [
      "a wide line",
      "line",
      0,
      chart(
        '<line data-tid="t" x1="0" y1="80" x2="390" y2="80" stroke="#f00" stroke-width="20"/>',
        "",
      ),
    ],
    [
      "a shape used again",
      "use",
      0,
      chart(
        '<defs><g id="s"><rect width="40" height="40" fill="#000"/></g></defs><use data-tid="t" href="#s" x="60" y="40"/>',
        "",
      ),
    ],
    [
      "a shape in a drawing with round corners",
      "rect",
      0,
      `<div style="width:390px;margin-left:50px;border-radius:24px;overflow:hidden">${chart('<rect data-tid="t" x="60" y="40" width="40" height="40" fill="#07c"/>', "margin-left:0")}</div>`,
    ],
  ];

  expect(await answersFor(page, pages)).toEqual({
    "a badge across the view's foot, aside": "refused",
    "a badge across the view's foot, lower": "refused",
    "a badge across the view's foot": "drawn",
    "a part that goes on past both sides of the view": "refused",
    "a word that goes on past both ends of its box": "refused",
    "a word a little taller than its box": "drawn",
    "more parts than can be told apart": "refused",
    "as many parts as can be told apart": "drawn",
    "a badge out of its card's corner": "drawn",
    "a badge gone out of its card": "refused",
    "a bar moved inside its chart": "refused",
    "a bar moved in its chart, which then goes into a grey section": "refused",
    "a badge over its backing by z-index, moved": "refused",
    "a rail of 3 px, moved": "refused",
    "a rail of 3 px": "drawn",
    "a table with columns of their own": "drawn",
    "a part wholly under another": "refused",
    "a picture that fills its box": "drawn",
    "parts cut by a box around them": "drawn",
    "a part moved in a line of text that says it cuts": "refused",
    "a list with a thick border, cut at its foot": "drawn",
    "a wide line": "drawn",
    "a shape used again": "drawn",
    "a shape in a drawing with round corners": "drawn",
  });
});

test("a pick with parts gets no picture under an effect on it, in it or around it, and one without parts gets one of its box", async ({
  page,
}) => {
  const card = (inner: string, style: string): string =>
    `<div data-tid="t" style="margin:40px;width:260px;padding:10px;background:#eee;${style}">${inner}</div>`;
  const orders = '<p style="margin:0">Paid orders</p>';
  const drawing = (held: string): string =>
    `<svg width="300" height="120" style="display:block;margin:40px"><rect width="300" height="120" fill="#eee"/>${held}</svg>`;
  const bar =
    '<rect data-tid="t" x="60" y="30" width="40" height="60" fill="#07c"/>';
  const label =
    '<foreignObject x="80" y="70" width="40" height="30"><div>Sum</div></foreignObject>';
  const section = (style: string, what: string): string =>
    `<section style="${style}">${what}</section>`;
  const pages: readonly Asked[] = [
    [
      "a card in a faded section",
      "div",
      0,
      section("opacity:.8", card(orders, "")),
    ],
    [
      "a card with a filter of its own",
      "div",
      0,
      card(orders, "filter:brightness(.9)"),
    ],
    ["a card that is faded itself", "div", 0, card(orders, "opacity:.8")],
    [
      "a card of a faded part and a plain one",
      "div",
      0,
      card(
        `<b style="display:block;width:60px;opacity:.5;background:#ed1837">Paid</b>${orders}`,
        "",
      ),
    ],
    [
      "a badge left in view by a clipped layer",
      "div",
      0,
      card(
        '<b style="display:block;width:60px;height:60px;background:#ed1837">Paid</b><i style="position:absolute;left:10px;top:10px;width:60px;height:60px;background:#cde;clip-path:inset(30px 0 0 0)"></i>',
        "position:relative",
      ),
    ],
    [
      "a card with an icon that has a clip and a fade in it",
      "div",
      0,
      card(
        `<svg width="24" height="24"><clipPath id="c"><rect width="20" height="20"/></clipPath><g clip-path="url(#c)"><rect width="24" height="24" fill="#07c" opacity=".5"/></g></svg>${orders}`,
        "",
      ),
    ],
    [
      "a blended part",
      "div",
      0,
      card(
        `${orders}<div style="mix-blend-mode:multiply"><p style="margin:8px 0;background:#ed1837">Paid</p></div>`,
        "",
      ),
    ],
    [
      "words for a screen reader",
      "div",
      0,
      card(
        `${orders}<div style="padding:8px 0;height:20px"><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0)">Close</span></div>`,
        "",
      ),
    ],
    [
      // Its page shows none, and its copy gives it one, which holds the badge.
      "a fixed badge in a card that has a filter in the copy alone",
      "div",
      0,
      `${copyHas("--f:brightness(1)")}<div data-tid="t" style="margin:60px 0 0 50px;width:300px;height:160px;background:#eee;filter:var(--f,none)"><b style="position:fixed;left:60px;top:70px;width:40px;height:20px;background:#ed1837">9</b></div>`,
    ],
    [
      "a bar of a chart in a faded section",
      "rect",
      0,
      section("opacity:.8", drawing(bar)),
    ],
    [
      "a bar that a mask fades out in its chart",
      "rect",
      0,
      '<svg width="390" height="165" style="display:block;margin:60px 0 0 50px"><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset=".4" stop-color="#fff"/><stop offset=".7" stop-color="#000"/></linearGradient><mask id="fade"><rect width="390" height="165" fill="url(#g)"/></mask><rect width="390" height="165" fill="#eee"/><g mask="url(#fade)"><rect data-tid="t" x="80" y="55" width="56" height="64" fill="#ed1837"/></g></svg>',
    ],
    [
      "a bar that its chart cuts by a clip around it",
      "rect",
      0,
      drawing(
        `<clipPath id="c"><rect x="0" y="0" width="300" height="60"/></clipPath><g clip-path="url(#c)">${bar}</g>`,
      ),
    ],
    [
      "a bar that its chart cuts by a clip in the copy alone",
      "rect",
      0,
      `${copyHas("--clip:inset(30px 0 0 0)")}${drawing(`<g style="clip-path:var(--clip,none)">${bar}</g>`)}`,
    ],
    [
      "words picked in a drawing, with no part of their own",
      "foreignobject",
      0,
      // The label's own part is in the picture, and tells nothing of the words.
      drawing(
        '<foreignObject data-tid="t" x="20" y="20" width="120" height="30">Paid</foreignObject><foreignObject x="80" y="50" width="40" height="30"><div>Sum</div></foreignObject>',
      ),
    ],
    [
      "a bar of a chart with a label beside it",
      "rect",
      0,
      drawing(`${bar}${label}`),
    ],
    [
      "a card in a section with a filter that changes nothing",
      "div",
      0,
      section("filter:brightness(1)", card(orders, "")),
    ],
    [
      "a bar of a chart that is faded itself",
      "rect",
      0,
      drawing(
        '<rect data-tid="t" x="60" y="30" width="40" height="60" fill="#07c" style="opacity:.5"/>',
      ),
    ],
    [
      "words in a faded section",
      "p",
      0,
      section("opacity:.8", '<p data-tid="t" style="margin:40px">Words</p>'),
    ],
    [
      "a card with a tip that is not shown",
      "div",
      0,
      card(`<b style="position:absolute;opacity:0">Tip</b>${orders}`, ""),
    ],
  ];

  expect(await answersFor(page, pages)).toEqual({
    "a card in a faded section": "refused",
    "a card with a filter of its own": "refused",
    "a card that is faded itself": "refused",
    "a card of a faded part and a plain one": "refused",
    "a badge left in view by a clipped layer": "refused",
    "a card with an icon that has a clip and a fade in it": "refused",
    "a blended part": "refused",
    "words for a screen reader": "refused",
    "a fixed badge in a card that has a filter in the copy alone": "refused",
    "a bar of a chart in a faded section": "refused",
    "a bar that a mask fades out in its chart": "refused",
    "a bar that its chart cuts by a clip around it": "refused",
    "a bar that its chart cuts by a clip in the copy alone": "refused",
    "a card in a section with a filter that changes nothing": "refused",
    "a bar of a chart that is faded itself": "refused",
    "words picked in a drawing, with no part of their own": "refused",
    "a bar of a chart with a label beside it": "drawn",
    "words in a faded section": "drawn",
    "a card with a tip that is not shown": "drawn",
  });
});

test("a box turned away, or piled in depth, gets no picture, and one that is only tilted or turned flat gets one", async ({
  page,
}) => {
  const card = (inner: string): string =>
    `<div data-tid="t" style="margin:40px;width:300px;height:160px;position:relative;background:#eee">${inner}</div>`;
  const face = (words: string, ground: string, style: string): string =>
    `<div style="position:absolute;inset:0;background:${ground};color:#fff;${style}"><h2 style="margin:10px">${words}</h2></div>`;
  /** A wrapper, of no size unless said, which holds two faces on each other. */
  const piled = (size: string, first: string, second: string): string =>
    card(
      `<div style="transform-style:preserve-3d;${size}">${face("Near", "#07c", first)}${face("Far", "#c40", second)}</div>`,
    );
  const hidden = "backface-visibility:hidden;";
  /** A word in a box of its own, under another. */
  const word = (style: string): string =>
    card(
      `<p>Here</p><b style="display:block;width:80px;background:#fc0;${style}">Word</b>`,
    );
  /** A box whose style puts a turned box, which hides its back, beside it. */
  const turnedPart = (part: string): string =>
    card(
      `<style>q${part}{content:"Away";display:block;background:#fc0;${hidden}transform:rotateY(180deg)}</style><q>Text</q>`,
    );
  const pages: readonly Asked[] = [
    ["a box turned away", "div", 0, word(`${hidden}transform:rotateY(180deg)`)],
    ["a box turned away by rotate", "div", 0, word(`${hidden}rotate:y 180deg`)],
    ["a box turned away by scale", "div", 0, word(`${hidden}scale:1 1 -1`)],
    [
      "a box brought nearer by translate, after two calc()s",
      "div",
      0,
      word(`${hidden}translate:calc(5% + 4px) calc(5% + 4px) 40px`),
    ],
    ["a part before a box, turned away", "div", 0, turnedPart("::before")],
    ["a part after a box, turned away", "div", 0, turnedPart("::after")],
    ["a box that hides its back", "div", 0, word(hidden)],
    [
      "one that is also moved by nothing in depth",
      "div",
      0,
      word(`${hidden}transform:translateZ(0)`),
    ],
    [
      "one that is turned flat",
      "div",
      0,
      word(`${hidden}transform:rotate(5deg)`),
    ],
    [
      "a box moved by a calc()",
      "div",
      0,
      word(`${hidden}translate:calc(50% + 4px)`),
    ],
    [
      "a box moved by two values of translate",
      "div",
      0,
      word(`${hidden}translate:10px 4px`),
    ],
    [
      "a box sized by two values of scale",
      "div",
      0,
      word(`${hidden}scale:.5 .8`),
    ],
    [
      "a box tilted in perspective",
      "div",
      0,
      card(
        '<div style="margin:20px;height:100px;background:#07c;color:#fff;transform:perspective(400px) rotateY(35deg)"><h2 style="margin:0">Tilted</h2></div>',
      ),
    ],
    [
      "a face tilted under its parent's perspective",
      "div",
      0,
      card(
        '<div style="perspective:400px"><div style="margin:20px;height:100px;background:#07c;transform:rotateX(40deg)">Tilted</div></div>',
      ),
    ],
    [
      // No face is moved in depth here.
      "faces in a box that keeps depth",
      "div",
      0,
      card(
        `<div style="transform-style:preserve-3d">${face("Far", "#c40", "")}${face("Near", "#07c", "translate:10px 4px")}</div>`,
      ),
    ],
    [
      "faces piled in a wrapper of no size",
      "div",
      0,
      piled("", "transform:translateZ(20px)", "transform:translateZ(-20px)"),
    ],
    [
      "faces piled in a wrapper of full size",
      "div",
      0,
      piled(
        "position:absolute;inset:0",
        "transform:translateZ(20px)",
        "transform:translateZ(-20px)",
      ),
    ],
    [
      "a box that keeps depth and is not rendered",
      "div",
      0,
      card(
        '<p>Here</p><div style="transform-style:preserve-3d;display:none">Away</div>',
      ),
    ],
  ];

  expect(await answersFor(page, pages)).toEqual({
    "a box turned away": "refused",
    "a box turned away by rotate": "refused",
    "a box turned away by scale": "refused",
    "a box brought nearer by translate, after two calc()s": "refused",
    "a part before a box, turned away": "refused",
    "a part after a box, turned away": "refused",
    "a box that hides its back": "drawn",
    "one that is also moved by nothing in depth": "drawn",
    "one that is turned flat": "drawn",
    "a box moved by a calc()": "drawn",
    "a box moved by two values of translate": "drawn",
    "a box sized by two values of scale": "drawn",
    "a box tilted in perspective": "drawn",
    "a face tilted under its parent's perspective": "drawn",
    "faces in a box that keeps depth": "refused",
    "faces piled in a wrapper of no size": "refused",
    "faces piled in a wrapper of full size": "refused",
    "a box that keeps depth and is not rendered": "drawn",
  });
});

test("a box that the copy cannot have gets no picture also where no element of it has a box, and one that shows nothing there is left out", async ({
  page,
}) => {
  const card = (inner: string): string =>
    `<div data-tid="t" style="margin:40px;width:300px;position:relative;background:#eee">${inner}</div>`;
  /** A card to scroll to, with this at its top. */
  const holding = (top: string): string =>
    `<div style="height:100px"></div>${card(`${top}<p style="margin:0;padding:40px 0">Body</p>`)}<div style="height:600px"></div>`;
  const stuck = (style: string, held: string): string =>
    `<div style="position:sticky;top:0;${style}">${held}</div>`;
  /** A stuck box, and after some room a card that it is out of the picture of. */
  const above = (box: string): string =>
    `${box}<div style="height:60px"></div>${card("<p>Body</p>")}<div style="height:600px"></div>`;
  /** An element of the page's own, which has no box. */
  const own = (name: string, shadow: string, held: string): string =>
    `<script>customElements.define("${name}",class extends HTMLElement{constructor(){super();${shadow}}})</script>${card(`<p style="margin:0"><${name} style="display:contents">${held}</${name}> order</p>`)}`;
  const turned = (style: string): string =>
    `<style>.c::before{content:"Away";display:block;background:#fc0;backface-visibility:hidden;transform:rotateY(180deg);${style}}</style>`;
  const total =
    '<div data-tid="t" style="margin:0 40px;width:300px;height:50px;background:#eee">Total</div>';
  /** A foot stuck to the view's end, with a placed part before or after it. */
  const foot = (part: string, style: string, room: number): string =>
    `<style>.f{position:sticky;bottom:0;height:30px;background:#333;color:#fff}.f${part}{content:"";position:absolute;${style}}</style><div style="height:${room}px"></div>${total}<div style="height:400px"></div><div class="f">Pay</div>`;
  const fade = "left:0;right:0;background:linear-gradient(transparent,#ed1837)";
  /** A stuck bar above the picture, with this before it. */
  const barWith = (before: string): string =>
    `<style>.b::before{${before}}</style>${above('<div class="b" style="position:sticky;top:0;height:20px;background:#fc0">Bar</div>')}`;
  /** A head stuck to the view's start, with a shadow under it. */
  const head = (room: number): string =>
    `<div style="position:sticky;top:0;height:40px;background:#ddd;box-shadow:0 10px 30px #000">Head</div><div style="height:${room}px"></div>${total}<div style="height:600px"></div>`;
  const pages: readonly Asked[] = [
    [
      "words in a stuck box of no height",
      "div",
      50,
      holding(stuck("height:0", "Label")),
    ],
    [
      "a badge after a stuck box of no height",
      "div",
      50,
      `<style>.s::after{content:"NEW";position:absolute;right:0;background:#ed1837}</style>${holding('<div class="s" style="position:sticky;top:0;height:0"></div>')}`,
    ],
    [
      "a bar in a stuck box of no height",
      "div",
      50,
      holding(
        stuck(
          "height:0",
          'Now<i style="display:block;width:80px;height:20px;background:#ed1837"></i>',
        ),
      ),
    ],
    ["words of an element without a box", "div", 0, own("x-label", "", "Paid")],
    [
      "a shadow of an element without a box",
      "div",
      0,
      own("x-badge", 'this.attachShadow({mode:"open"}).textContent="Paid"', ""),
    ],
    [
      "a turned part before a box without one",
      "div",
      0,
      `${turned("")}${card('<span class="c" style="display:contents"><i>Text</i></span>')}`,
    ],
    [
      "a turned part before a hidden box",
      "div",
      0,
      `${turned("visibility:visible")}${card('<div class="c" style="visibility:hidden">x</div><p>Text</p>')}`,
    ],
    [
      "words that hang below a stuck box into the picture",
      "div",
      5,
      above(stuck("height:10px;white-space:pre", "1\n2\n3\n4\n5\n6\n7\n8")),
    ],
    [
      "words that run out of a stuck box into the picture",
      "div",
      5,
      `${stuck("width:10px;white-space:nowrap", "A long line of words")}<div data-tid="t" style="position:absolute;left:40px;top:10px;width:200px;height:60px;background:#eee"></div><div style="height:600px"></div>`,
    ],
    [
      "a part that hangs above a stuck foot into the picture",
      "div",
      0,
      `<div style="height:240px"></div>${card("<p>Body</p>")}<div style="height:400px"></div><div style="position:sticky;bottom:0;height:30px">Pay<b style="position:absolute;bottom:100%;left:60px;width:40px;height:100px;background:#ed1837">New</b></div>`,
    ],
    [
      "the shadow that a stuck box casts into the picture",
      "div",
      5,
      above(
        stuck(
          "height:20px;background:#fc0;filter:drop-shadow(0 100px 0 #000)",
          "Bar",
        ),
      ),
    ],
    [
      "a fade before a stuck foot",
      "div",
      0,
      foot("::before", `${fade};bottom:100%;height:40px`, 300),
    ],
    [
      "a fade that a transform moves up",
      "div",
      0,
      foot(
        "::before",
        `${fade};top:0;height:40px;transform:translateY(-100%)`,
        300,
      ),
    ],
    [
      "an arrow of borders after a stuck foot",
      "div",
      0,
      foot(
        "::after",
        "left:150px;bottom:100%;border:20px solid transparent;border-bottom-color:#ed1837",
        310,
      ),
    ],
    [
      "a fade as tall as its padding",
      "div",
      0,
      foot("::before", `${fade};bottom:100%;height:0;padding-top:40px`, 300),
    ],
    ["the shadow of a stuck head", "div", 10, head(40)],
    [
      "words in a stuck box that is cut sideways",
      "div",
      50,
      holding(stuck("height:0;overflow-x:clip", "Label")),
    ],
    [
      "a stuck foot with no part before or after it",
      "div",
      0,
      `<div style="height:300px"></div>${total}<div style="height:400px"></div><div style="position:sticky;bottom:0;height:30px;background:#333;color:#fff">Pay</div>`,
    ],
    [
      "a stuck bar with a placed part of no content",
      "div",
      5,
      barWith("position:absolute"),
    ],
    [
      "a stuck bar with a placed part that is hidden",
      "div",
      5,
      barWith('content:"";position:absolute;visibility:hidden'),
    ],
    [
      // In the flow of the foot, and shown above it.
      "a part before a stuck foot that a transform moves up",
      "div",
      0,
      `<style>.f{position:sticky;bottom:0;height:30px}.f::before{content:"";display:block;height:72px;transform:translateY(-72px);background:#0a5}</style><div style="height:300px"></div>${total}<div style="height:400px"></div><div class="f">Pay</div>`,
    ],
    [
      "the shadow of a stuck head's words",
      "div",
      5,
      above(stuck("height:20px;text-shadow:0 130px 0 #0a5", "HEAD")),
    ],
    [
      "the outline of a stuck head",
      "div",
      5,
      above(stuck("height:20px;outline:130px solid #0a5", "HEAD")),
    ],
    [
      "the outline of a stuck head, set off from it",
      "div",
      5,
      above(
        stuck(
          "height:20px;outline:2px solid #0a5;outline-offset:130px",
          "HEAD",
        ),
      ),
    ],
    [
      "words that hang below a stuck box shown larger",
      "div",
      5,
      `<div style="transform:scale(2);transform-origin:0 0;width:100px">${stuck("height:5px;white-space:pre", "1\n2\n3\n4")}</div><div style="height:100px"></div>${card("<p>Body</p>")}<div style="height:600px"></div>`,
    ],
    [
      // It has no size to tell how large it is shown, and what it is in has.
      "the outline of a stuck box of no height, shown larger",
      "div",
      5,
      `<div style="transform:scale(2);transform-origin:0 0;width:100px;height:5px">${stuck("height:0;outline:60px solid #0a5", "")}</div><div style="height:60px"></div>${card("<p>Body</p>")}<div style="height:600px"></div>`,
    ],
    [
      "a stuck head with a drawing in it, far above",
      "div",
      5,
      above(
        stuck(
          "height:20px",
          '<svg width="16" height="16"><rect width="16" height="16"/></svg>',
        ),
      ),
    ],
    [
      "a stuck head with an empty element in it, far above",
      "div",
      5,
      above(stuck("height:20px", "Head<i></i>")),
    ],
    [
      "a closed shadow written in a page a person comments on",
      "div",
      0,
      card(
        '<div style="height:40px"><template shadowrootmode="closed">in</template></div>',
      ),
    ],
    // The app's own scroll bars are in a closed shadow.
    ["a plain card of an html page", "div", 0, card("<p>Body</p>")],
    ["the shadow of a stuck head, far above", "div", 10, head(140)],
    [
      "a stuck bar with a height, above the picture",
      "div",
      5,
      above(stuck("height:20px;background:#fc0", "Bar")),
    ],
    [
      "a scrolled list above the picture, whose rows would reach it",
      "div",
      0,
      `<ul style="height:40px;overflow:auto;margin:0">${"<li>A row</li>".repeat(20)}</ul><script>document.querySelector("ul").scrollTop=30</script>${card("<p>Body</p>")}`,
    ],
    [
      "a stuck box that is hidden",
      "div",
      50,
      holding(stuck("height:0;visibility:hidden", "Label")),
    ],
    [
      "a box that keeps depth, faded out",
      "div",
      0,
      card(
        '<div style="opacity:0;transform-style:preserve-3d">x</div><p>Text</p>',
      ),
    ],
  ];

  expect(await answersFor(page, pages)).toEqual({
    "words in a stuck box of no height": "refused",
    "a badge after a stuck box of no height": "refused",
    "a bar in a stuck box of no height": "refused",
    "words of an element without a box": "refused",
    "a shadow of an element without a box": "refused",
    "a turned part before a box without one": "refused",
    "a turned part before a hidden box": "refused",
    "words that hang below a stuck box into the picture": "refused",
    "words that run out of a stuck box into the picture": "refused",
    "a part that hangs above a stuck foot into the picture": "refused",
    "the shadow that a stuck box casts into the picture": "refused",
    "a fade before a stuck foot": "refused",
    "a fade that a transform moves up": "refused",
    "an arrow of borders after a stuck foot": "refused",
    "a fade as tall as its padding": "refused",
    "the shadow of a stuck head": "refused",
    "words in a stuck box that is cut sideways": "refused",
    "a stuck foot with no part before or after it": "drawn",
    "a stuck bar with a placed part of no content": "drawn",
    "a stuck bar with a placed part that is hidden": "drawn",
    "a part before a stuck foot that a transform moves up": "refused",
    "the shadow of a stuck head's words": "refused",
    "the outline of a stuck head": "refused",
    "the outline of a stuck head, set off from it": "refused",
    "words that hang below a stuck box shown larger": "refused",
    "the outline of a stuck box of no height, shown larger": "refused",
    "a stuck head with a drawing in it, far above": "drawn",
    "a stuck head with an empty element in it, far above": "drawn",
    "a closed shadow written in a page a person comments on": "refused",
    "a plain card of an html page": "drawn",
    "the shadow of a stuck head, far above": "drawn",
    "a stuck bar with a height, above the picture": "drawn",
    "a scrolled list above the picture, whose rows would reach it": "drawn",
    "a stuck box that is hidden": "drawn",
    "a box that keeps depth, faded out": "drawn",
  });
});

test("a part that something covers gets no picture, on the page or in the copy alone", async ({
  page,
}) => {
  // Not in the colour of a plain link, which is refused by itself.
  const link = `<a href="#t" style="${OVER}color:#111"></a>`;
  /** A tile of the card's colours, over which the badge lies on the page. */
  const tile = (left: number): string =>
    `<i style="position:absolute;left:${left}px;top:20px;width:30px;height:24px;background:#cde;z-index:var(--tiles,0)"></i>`;
  const pages: readonly Asked[] = [
    ["under a link over the card", "div", 0, stack("", link)],
    [
      "under two layers that show it",
      "div",
      0,
      stack("", `<i style="${OVER}"></i><i style="${OVER}"></i>`),
    ],
    [
      "under two tiles in the copy alone",
      "div",
      0,
      `${copyHas("--tiles:2")}<div data-tid="t" style="position:relative;margin:40px;width:300px;height:120px;background:#eee">${tile(20)}${tile(50)}<b style="position:absolute;left:20px;top:20px;width:60px;height:24px;background:#ed1837;z-index:1">Paid</b></div>`,
    ],
  ];

  expect(await answersFor(page, pages)).toEqual({
    "under a link over the card": "refused",
    "under two layers that show it": "refused",
    "under two tiles in the copy alone": "refused",
  });
});

test("what stands before a box that has none, and the shadow of a hidden box, are drawn with their files", async ({
  page,
}) => {
  const files = { "red.png": await colourFile(page, "#f00") };
  const card = (inner: string): string =>
    `<div data-tid="t" style="margin:40px;width:300px;height:80px;background:#eee">${inner}</div>`;
  const pages = [
    [
      "a picture before a box that has none",
      `<style>.c::before{content:"";display:block;width:80px;height:30px;background:url(red.png)}</style>${card('<span class="c" style="display:contents"></span>')}`,
    ],
    // The part that shows casts it from above the picture onto the card.
    [
      "the shadow that a hidden box casts by its part",
      `<div style="visibility:hidden;filter:drop-shadow(0 60px 0 #00f)"><i style="display:block;visibility:visible;width:80px;height:20px;background:url(red.png)"></i></div>${card("")}`,
    ],
  ] as const;

  const colours: Record<string, unknown> = {};
  for (const [name, html] of pages) {
    const { draw } = await openBare(page, html, files);
    const picture = await draw("t", "div");
    colours[name] = (
      await read(page, picture, { there: inPicture(10, 10) })
    ).there;
  }

  expect(colours).toEqual({
    "a picture before a box that has none": "#ff0000",
    "the shadow that a hidden box casts by its part": "#0000ff",
  });
});

test("what only seems to hide something, or to be missing, is drawn as the page shows it", async ({
  page,
}) => {
  const files = { "red.png": await colourFile(page, "#f00") };
  const card = (inner: string): string =>
    `<div data-tid="t" style="margin:40px;width:200px;height:80px;background:#0a5">${inner}</div>`;
  /** Each with its element's tag, and where in it a colour is read. */
  const pages = [
    [
      "a picture that its drawing shows again, from elsewhere in it",
      '<svg width="380" height="260" style="display:block"><g id="badge"><image href="red.png" x="300" y="200" width="40" height="40"/></g><use data-tid="t" href="#badge" x="-260" y="-160"/></svg>',
      "use",
      inPicture(20, 20),
    ],
    [
      "a dialog that is not over the page, away from the card",
      `${card("")}<dialog open style="margin:200px 0 0 auto;width:60px;height:30px">Hi</dialog>`,
      "div",
      inPicture(10, 10),
    ],
    [
      "a preview shown larger with no shadow, away from the card",
      `${card("")}<iframe srcdoc="Preview" style="position:absolute;left:390px;top:60px;width:25px;height:32px;transform:scale(2);transform-origin:0 0;border:0"></iframe>`,
      "div",
      inPicture(10, 10),
    ],
    [
      "a ground picture of the root's, blended as usual",
      '<style>html{height:100%;background:linear-gradient(#f80,#f80) #37a!important}</style><div data-tid="t" style="margin:40px;width:200px;height:80px"></div>',
      "div",
      inPicture(10, 10),
    ],
    [
      "a line of text that says to cut",
      card(
        '<span style="overflow:hidden"><b style="background:#ed1837;color:#ed1837">Bold</b></span>',
      ),
      "div",
      inPicture(5, 8),
    ],
  ] as const;

  const colours: Record<string, unknown> = {};
  for (const [name, html, tagName, there] of pages) {
    const { draw } = await openBare(page, html, files);
    const picture = await draw("t", tagName);
    colours[name] = (await read(page, picture, { there })).there;
  }

  expect(colours).toEqual({
    "a picture that its drawing shows again, from elsewhere in it": "#ff0000",
    "a dialog that is not over the page, away from the card": "#00aa55",
    "a preview shown larger with no shadow, away from the card": "#00aa55",
    "a ground picture of the root's, blended as usual": "#ff8800",
    "a line of text that says to cut": "#ed1837",
  });
});

test("a chart that goes on changing while it is drawn gets the picture of its bar as it was picked", async ({
  page,
}) => {
  // Its script moves the bar each time a picture is decoded, as a drawing's are.
  const { frame, draw } = await openBare(
    page,
    `<svg width="390" height="165" style="display:block;margin:60px 0 0 50px"><rect width="390" height="165" fill="#eee"/><rect data-tid="t" x="80" y="55" width="56" height="64" fill="#ed1837"/></svg><script>const bar=document.querySelector("[data-tid]");const decode=HTMLImageElement.prototype.decode;HTMLImageElement.prototype.decode=async function(){await decode.call(this);bar.setAttribute("x",String(Number(bar.getAttribute("x"))+100))}</script>`,
    {},
  );

  const picture = await draw("t", "rect");

  await expect(frame.locator('[data-tid="t"]')).not.toHaveAttribute("x", "80");
  expect(
    await read(page, picture, {
      bar: inPicture(28, 32),
      beside: inPicture(-10, 32),
    }),
  ).toEqual({ size: size(96, 104), bar: "#ed1837", beside: "#eeeeee" });
});

/** A DevTools session of the framed page, which has a process of its own. */
async function frameSession(page: Page): Promise<CDPSession> {
  const framed = page.frame({ url: `${OWN}/page.html` });
  if (framed === null) throw new Error("no page is framed");
  return page.context().newCDPSession(framed);
}

test("a page whose text grows with the system's gets no picture", async ({
  page,
}) => {
  // By this tag its text is larger in its frame than an image has it, here a
  // word in a box that stays as it is.
  const pages = [
    ["it asks for that", '<meta name="text-scale" content="scale">', "28.8px"],
    ["it does not", "", "18px"],
  ] as const;

  const answers: Record<string, string> = {};
  for (const [name, asked, shownAt] of pages) {
    const { frame, draw } = await openPage(page, {
      html: `<!doctype html><html><head><meta charset="utf-8">${asked}</head><body style="margin:0"><div data-tid="t" style="margin:40px;width:300px;height:80px;background:#eee;font-size:large">Word</div></body></html>`,
      kind: "page",
      limit: "unhurried",
      size: { width: 600, height: 420 },
      files: {},
    });
    const browser = await frameSession(page);
    await browser.send("Emulation.setEmulatedOSTextScale", { scale: 1.5 });
    await expect(frame.locator('[data-tid="t"]')).toHaveCSS(
      "font-size",
      shownAt,
    );
    answers[name] = (await draw("t", "div")) === null ? "refused" : "drawn";
  }

  expect(answers).toEqual({
    "it asks for that": "refused",
    "it does not": "drawn",
  });
});

test("a browser set to larger text by default still gets its picture", async ({
  page,
}) => {
  const { frame, draw } = await openBare(
    page,
    '<div data-tid="t" style="margin:40px;width:300px;background:#eee"><p>Card</p></div>',
    {},
  );
  const browser = await frameSession(page);
  await browser.send("Page.setFontSizes", {
    fontSizes: { standard: 24, fixed: 20 },
  });
  await expect(frame.locator("p")).toHaveCSS("font-size", "24px");

  expect(await draw("t", "div")).not.toBeNull();
});

test("an element that a script made is drawn by the page it was picked in, and by none loaded after it", async ({
  page,
}) => {
  // With no id for a drawing and no place in the file, only a selector can name
  // it in a page loaded anew, and there that can be another element.
  const made = (look: string): string =>
    `<script>const card=document.createElement("div");card.id="made";card.style="width:200px;height:120px;${look}";document.body.append(card)</script>`;
  const first = await openBare(page, made("margin:40px;background:#07c"), {});
  const picked = await first.pick(100, 100);
  expect(picked).toMatchObject({ tid: null, marker: null, selector: "#made" });
  expect(await first.send(picked)).not.toBeNull();

  const again = await openBare(
    page,
    made("margin:200px 0 0 300px;background:#0a7"),
    {},
  );
  expect(await again.commentPlace("#made")).toEqual({
    x: 300,
    y: 200,
    width: 200,
    height: 120,
    isCutOff: false,
  });
  expect(await again.send(picked)).toBeNull();
  // The page does not go by a selector that it is handed either.
  const { node, selector, tagName } = picked;
  expect(await again.drawBy({ node, selector, tagName })).toBeNull();
});

test("a comment's place follows its selector, and the drawing of a pick stays with the element picked", async ({
  page,
}) => {
  const { frame, pick, commentPlace, send } = await openBare(
    page,
    `<div id="card" data-tid="card" style="position:absolute;left:40px;top:40px;width:200px;height:120px;background:#07c"></div><div id="other" style="position:absolute;left:300px;top:40px;width:100px;height:60px;background:#0a7"></div>`,
    {},
  );
  const picked = await pick(100, 100);
  expect(picked).toMatchObject({ tid: "card", selector: "#card" });
  const drawingOfCard = async () =>
    read(page, await send(picked), { middle: [240, 160] });
  const card = { size: size(240, 160), middle: "#0077cc" };
  expect(await commentPlace("#card")).toEqual({
    x: 40,
    y: 40,
    width: 200,
    height: 120,
    isCutOff: false,
  });
  expect(await drawingOfCard()).toEqual(card);

  // The other element takes over what named the card.
  await frame.locator("#other").evaluate((other) => {
    const card = document.getElementById("card");
    card?.removeAttribute("id");
    card?.removeAttribute("data-tid");
    other.id = "card";
    other.setAttribute("data-tid", "card");
  });
  expect(await commentPlace("#card")).toEqual({
    x: 300,
    y: 40,
    width: 100,
    height: 60,
    isCutOff: false,
  });
  expect(await drawingOfCard()).toEqual(card);
});

test("an element that a closed fold or no opacity leaves undrawn is placed as not drawn, and gets no drawing", async ({
  page,
}) => {
  const { frame, pick, commentPlace, send } = await openBare(
    page,
    `<details open style="position:absolute;left:40px;top:40px;width:200px"><summary>More</summary><div id="folded" style="height:100px;background:#07c"></div></details><div id="faded" style="position:absolute;left:300px;top:40px;width:200px;height:120px;background:#0a7"></div>`,
    {},
  );
  const folded = await pick(100, 100);
  const faded = await pick(400, 100);
  expect(folded).toMatchObject({ selector: "#folded" });
  expect(faded).toMatchObject({ selector: "#faded" });
  expect(await send(folded)).not.toBeNull();
  expect(await send(faded)).not.toBeNull();

  await frame.locator("details").evaluate((fold) => {
    fold.removeAttribute("open");
  });
  await frame.locator("#faded").evaluate((element) => {
    element.style.opacity = "0";
  });

  expect(await commentPlace("#folded")).toBe("not-drawn");
  expect(await send(folded)).toBeNull();
  expect(await commentPlace("#faded")).toBe("not-drawn");
  expect(await send(faded)).toBeNull();
});

test("a page's style for the marks that a drawing puts on its copy does not show in the picture", async ({
  page,
}) => {
  // The rule names a small part too: one that chooses nothing is not copied.
  const { draw } = await openBare(
    page,
    `<style>.card{background:#07c}.name{margin:0;padding:20px;background:#0a7}.dot,[data-traycer-innermost],[data-traycer-placed]{background:#f00}</style><div class="card" data-tid="t" style="position:absolute;left:40px;top:40px;width:200px;height:120px"><p class="name">Profiles</p><b class="dot" style="position:absolute;right:0;bottom:0;width:4px;height:4px"></b></div>`,
    {},
  );

  const found = await screenAndPicture(
    page,
    await draw("t", "div"),
    { x: 20, y: 20, width: 240, height: 160 },
    { onThePart: [30, 30], onTheElement: [30, 130] },
  );

  expect(found.screen).toEqual({
    onThePart: "#00aa77",
    onTheElement: "#0077cc",
  });
  expect(found.picture).toMatchObject(found.screen);
});

test("forty round parts over one another, with lines of text, are drawn", async ({
  page,
}) => {
  // The drawing tells its parts apart by colour, and their soft edges mix them.
  const { draw } = await openBare(
    page,
    `<style>.dot{display:inline-block;overflow:hidden;border-radius:99px;margin-left:-10px}.dot>i{display:block;width:24px;height:24px;background:#07c}</style><div data-tid="t" style="width:300px;padding-left:10px">${'<span class="dot"><i></i></span>'.repeat(40)}<div>Forty people</div><div>are on this task</div></div>`,
    {},
  );

  expect(await draw("t", "div")).not.toBeNull();
});

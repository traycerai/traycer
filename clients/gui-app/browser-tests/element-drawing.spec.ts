import { readFileSync } from "node:fs";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";

import type { DrawingFixture } from "../src/__tests__/browser/element-drawing-fixture.ts";
import { fixture } from "./support/fixtures.ts";

// Browser regression: the picture a framed page draws of one of its elements,
// for the card a person sends to a bot. The drawing is a copy of the page made
// into an image, so only a browser can tell what comes out: single pixels of
// the picture say whether each thing is in it as the page shows it, and a thing
// no copy can show gets no picture at all.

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
  },
): Promise<OpenPage> {
  const served = await page.evaluate(
    ({ html, kind }) =>
      (window as FixtureWindow).__drawing?.documentOf(html, kind),
    { html: input.html, kind: input.kind },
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
.cell{display:block;width:40px;height:30px;margin:0}
#typed{left:0;top:0;color:#f00}#ticked{left:80px;top:0;appearance:none}#ticked:checked{background:#0f0}
#chosen{left:160px;top:0;color:#0ff;appearance:none}#long{left:240px;top:0;color:#ff0;resize:none}
#list{left:320px;top:0}#code{left:400px;top:0}
#faded{left:480px;top:0;background:#08f;opacity:0;animation:appear 1ms forwards}
#after{left:0;top:60px}#after::after{content:"";display:block;width:40px;height:30px;background:#80f;opacity:0;animation:appear 1ms forwards}
@keyframes appear{to{opacity:1}}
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
#letter{left:240px;top:240px;color:transparent}#letter::first-letter{background:url(letter.png)}
#pointed{left:320px;top:240px}#pointed:target{background:#4f8}
#mixed{left:400px;top:240px;color:#c9f}.mix>b{background:#fc9;font-weight:400}
#unchosen{left:480px;top:240px;appearance:none;background:#9cf}
#vector{left:560px;top:240px;background:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='40' height='30'><linearGradient id='a'><stop stop-color='%2397f'/></linearGradient><rect width='40' height='30' fill='url(%23a)'/></svg>")}
#far-off{position:absolute;left:120px;top:500px;width:0;height:0}
#far-off::before{content:"";position:absolute;top:-280px;width:40px;height:30px;background:url(before.png)}
</style></head><body><div id="card" data-tid="card">
<input class="at" id="typed"><input class="at" id="ticked" type="checkbox">
<select class="at" id="chosen"><option>&#160;</option><option>&#9608;&#9608;</option></select>
<textarea class="at" id="long"></textarea>
<div class="at" id="list"><p class="cell"></p><p class="cell" style="background:#0f8"></p></div>
<pre class="at" id="code"><code><i class="cell" style="display:inline-block"></i><i class="cell" style="display:inline-block;background:#f80"></i></code></pre>
<div class="at" id="faded"></div><div class="at" id="after"></div><div class="at" id="hover"></div>
<a class="at" id="link" href="https://example.com/"></a>
<div class="at" id="inserted"></div><div class="at" id="adopted"></div>
<img class="at" id="photo" src="photo.png" alt=""><div class="at" id="tiled"></div>
<div class="at" id="over"><img src="under.png" alt=""><b>&#9608;</b></div>
<span class="at" id="plain">&#9608;&#9608;</span><div class="blank"></div><div class="at" id="named-after"></div>
<svg class="at" id="patterned"><pattern id="tiles" width="40" height="30" patternUnits="userSpaceOnUse"><image href="pattern.png" width="40" height="30" preserveAspectRatio="none"/></pattern><rect width="40" height="30" fill="url(#tiles)"/></svg>
<input type="submit" id="labelled"><select id="many" multiple size="3"><option>&#160;</option></select>
<div class="at" id="bracket"></div><div class="at" id="quote"></div><div class="at" id="escaped"></div>
<div class="at" id="letter">&#9608;</div><div class="at" id="pointed"></div>
<div class="at mix" id="mixed">&#10;&#9608;<b>&#160;</b></div>
<input class="at" id="unchosen" type="radio" name="choice"><div class="at" id="vector"></div>
</div><div id="far-off"></div><script>
typed.value="\\u2588\\u2588";ticked.checked=true;chosen.selectedIndex=1;long.value="\\u2588\\u2588";
list.scrollTop=30;code.scrollLeft=40;mixed.scrollTop=30;location.hash="pointed";
const adopted=new CSSStyleSheet();adopted.replaceSync("#adopted{background:#088}");document.adoptedStyleSheets=[adopted];
const later=document.createElement("style");document.head.append(later);later.sheet.insertRule("#inserted{background:#880}");
</script></body></html>`;

test("an element is drawn with what was typed, scrolled, faded in and loaded on it", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: CARD,
    kind: "board",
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
      "letter.png": await colourFile(page, "#f48"),
      "after.png": await colourFile(page, "#d6a"),
    },
  });
  const card = frame.locator("#card");
  await expect
    .poll(() =>
      card.evaluate(() => ({
        hovers: matchMedia("(hover:hover)").matches,
        faded: document
          .getAnimations()
          .every((animation) => animation.playState === "finished"),
      })),
    )
    .toEqual({ hovers: true, faded: true });

  const picture = await draw("card", "div");

  expect(
    await read(page, picture, {
      typed: inPicture(8, 15),
      ticked: inPicture(88, 15),
      chosen: inPicture(168, 15),
      textarea: inPicture(248, 15),
      scrolledList: inPicture(328, 15),
      scrolledSideways: inPicture(408, 15),
      fadedIn: inPicture(488, 15),
      fadedInAfter: inPicture(8, 75),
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
      firstLetterFile: inPicture(248, 255),
      pointedAt: inPicture(328, 255),
      movedText: inPicture(408, 255),
      styledChild: inPicture(427, 255),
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
    scrolledList: "#00ff88",
    scrolledSideways: "#ff8800",
    fadedIn: "#0088ff",
    fadedInAfter: "#8800ff",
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
    firstLetterFile: "#ff4488",
    pointedAt: "#44ff88",
    movedText: "#cc99ff",
    styledChild: "#ffcc99",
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

// Three passages taller than the frame, each with a box of its own colour; a
// one-pixel line on a box that starts between two pixels; and a box far to the
// side, on a page whose own colour goes on past the view.
const PASSAGES = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{background:#650!important}body{margin:0}section{position:relative;height:600px}div{position:absolute;left:40px;top:100px;width:200px;height:60px}
</style></head><body>
<section style="background:#400"><div data-tid="first" style="background:#f00"></div></section>
<section style="background:#040"><div data-tid="second" style="background:#0f0"></div></section>
<section style="background:#004"><div data-tid="third" style="background:#00f"></div></section>
<div data-tid="askew" style="left:400.4px;top:900px;width:100px;height:40px;background:#000"><div style="left:50px;top:0;width:1px;height:40px;background:#fff"></div></div>
<div data-tid="aside" style="left:1400px;top:700px;width:200px;background:#f0f"></div>
<div style="left:1700px;top:0;width:1px;height:1px"></div>
</body></html>`;

test("an element of a scrolled page is drawn where it is, sharp, in view or not", async ({
  page,
}) => {
  const { frame, draw } = await openPage(page, {
    html: PASSAGES,
    kind: "page",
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
  // Out of view to the side.
  expect(await read(page, await draw("aside", "div"), points)).toEqual({
    size: pictureSize,
    box: "#ff00ff",
    around: "#665500",
  });
  // A picture behind the page goes on there too, which the drawing cannot show.
  await frame.locator("html").evaluate((root) => {
    root.style.setProperty(
      "background-image",
      "linear-gradient(#650, #650)",
      "important",
    );
  });
  expect(await draw("aside", "div")).toBeNull();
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

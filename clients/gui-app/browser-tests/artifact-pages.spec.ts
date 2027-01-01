import { expect, test, type Frame, type Page } from "@playwright/test";

import { chromeLaunchOptions, fixture } from "./support/fixtures.ts";

// The pages site's starter page and service worker, against a fixture that
// plays the app. Only a real browser runs a service worker, and Playwright
// turns Chrome's walls between sites off; this flag list puts them back.
test.use({
  launchOptions: chromeLaunchOptions(["--disable-features=Translate"]),
  actionTimeout: 10_000,
  // A trace records every frame, and waits for good on the looping one.
  trace: "off",
});

// What the fixture puts on `window`. Its own file is in the app's type
// program, which this spec's cannot load.
interface AppRead {
  readonly kind: "read" | "cancel";
  readonly id: string;
  readonly path: string | null;
  readonly offset: number | null;
}

declare global {
  interface Window {
    __heard?: string[];
    /** The probe of `artifact-pages-frame.tsx`. */
    __artifactFrame?: {
      release(): void;
      waiting(): number;
    };
    __artifactApp?: {
      readonly log: string[];
      readonly reads: AppRead[];
      boot(name: string): void;
      give(mountId: string): Promise<void>;
      openPage(mountId: string): Promise<void>;
      openForms(mountId: string): Promise<void>;
      onlyFramePages(): void;
      hold(offset: number): void;
      release(): void;
      refuse(path: string): void;
    };
    /** The two fetches the replaced-channel test leaves running in a page. */
    __slow?: {
      readonly cancellation: AbortController;
      readonly kept: Promise<number>;
    };
  }
}

const log = (page: Page) =>
  page.evaluate(() => window.__artifactApp?.log.slice() ?? []);
const reads = (page: Page) =>
  page.evaluate(() => window.__artifactApp?.reads.slice() ?? []);

async function boot(page: Page): Promise<void> {
  await page.goto(fixture("artifact-pages"));
  await page.evaluate(() => window.__artifactApp?.boot("one"));
  await expect.poll(() => log(page)).toContain("starter-ready");
}

async function openPage(page: Page, mountId: string): Promise<Frame> {
  await page.evaluate((id) => window.__artifactApp?.openPage(id), mountId);
  const frame = page.frame({ name: mountId });
  if (frame === null) throw new Error(`no frame for ${mountId}`);
  return frame;
}

const statusOf = (frame: Frame, url: string) =>
  frame.evaluate(async (path) => (await fetch(path)).status, url);

test("a page with a style, a script, a picture and a fetch loads over the channel", async ({
  page,
}) => {
  await boot(page);
  const frame = await openPage(page, "m1");

  await expect(frame.locator("p")).toHaveCSS("color", "rgb(1, 2, 3)");
  expect(
    await frame.evaluate(() => ({
      ran: "ran" in window,
      picture: document.images[0].naturalWidth,
    })),
  ).toEqual({ ran: true, picture: 7 });
  // Several pieces, and a range across their borders.
  expect(
    await frame.evaluate(async () => {
      const response = await fetch("big.bin", {
        headers: { Range: "bytes=524000-1100000" },
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        status: response.status,
        length: bytes.length,
        right: bytes.every(
          (byte, i) =>
            byte === (((i + 524_000) * 31 + ((i + 524_000) >> 8)) & 255),
        ),
        policy: response.headers.get("content-security-policy"),
        allowOrigin: response.headers.get("access-control-allow-origin"),
      };
    }),
  ).toEqual({
    status: 206,
    length: 576_001,
    right: true,
    policy: expect.stringContaining(
      `frame-ancestors ${new URL(page.url()).origin}`,
    ),
    allowOrigin: null,
  });
  expect(await statusOf(frame, "nope.txt")).toBe(404);
  expect(await statusOf(frame, "/outside-a-mount.txt")).toBe(404);
});

test("a page stuck in a loop leaves another artifact's page running", async ({
  page,
  context,
}) => {
  // Two addresses of one site, like two artifacts on the real pages site.
  const open = async (tab: Page, name: string): Promise<Frame> => {
    await tab.goto(fixture("artifact-pages"));
    await tab.evaluate((id) => window.__artifactApp?.boot(id), name);
    await expect.poll(() => log(tab)).toContain("starter-ready");
    return openPage(tab, "m1");
  };
  const stuck = await open(page, "one.pages");
  // Opened first: Playwright cannot open a tab while it has a frame to
  // record that answers nothing.
  const healthy = await open(await context.newPage(), "two.pages");

  await stuck.evaluate(() => {
    setTimeout(() => {
      for (;;);
    });
  });

  expect(await statusOf(healthy, "a.js")).toBe(200);
});

test("an artifact's host serves only the pages site's files", async ({
  page,
}) => {
  await boot(page);
  const frame = await openPage(page, "m1");

  // Under `/.traycer/` the worker stands aside, so the server answers.
  expect(await statusOf(frame, "/.traycer/v1/nope.js")).toBe(404);
  const { port } = new URL(page.url());
  const response = await page.request.get("/sandbox/index.html", {
    headers: { host: `artifact-one.localhost:${port}` },
  });
  expect(response.status()).toBe(404);
});

test("the starter refuses to be framed by another origin", async ({
  page,
  baseURL,
}) => {
  const refusals: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("frame-ancestors"))
      refusals.push(message.text());
  });
  const other = new URL(fixture("artifact-pages"), baseURL);
  other.hostname = "localhost";
  await page.goto(other.href);

  await page.evaluate(() => window.__artifactApp?.boot("one"));

  await expect.poll(() => refusals.length).toBeGreaterThan(0);
  expect(await log(page)).toEqual([]);
});

test("after the worker is unregistered under an open page, fetches keep working", async ({
  page,
}) => {
  await boot(page);
  const first = await openPage(page, "m1");
  await first.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration("/");
    await registration?.unregister();
  });

  // A new mount makes the starter find no worker and register it again.
  const second = await openPage(page, "m2");

  expect(
    (await log(page)).filter((kind) => kind === "starter-ready"),
  ).toHaveLength(2);
  expect(await statusOf(second, "a.js")).toBe(200);
  expect(await statusOf(first, "a.js")).toBe(200);
});

test("a worker the browser stopped asks once for its channel", async ({
  page,
}) => {
  await boot(page);
  const frame = await openPage(page, "m1");
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("ServiceWorker.enable");

  await devtools.send("ServiceWorker.stopAllWorkers");

  expect(
    await frame.evaluate(() =>
      Promise.all(
        ["a.js", "s.css", "p.svg"].map(
          async (url) => (await fetch(url)).status,
        ),
      ),
    ),
  ).toEqual([200, 200, 200]);
  expect(
    (await log(page)).filter((kind) => kind === "need-port:m1"),
  ).toHaveLength(1);
});

test("two mounts using the same read ids each get their own bytes", async ({
  page,
}) => {
  await boot(page);
  const one = await openPage(page, "m1");
  const two = await openPage(page, "m2");
  // New channels, so both count from the start.
  await page.evaluate(async () => {
    await window.__artifactApp?.give("m1");
    await window.__artifactApp?.give("m2");
    window.__artifactApp?.hold(0);
  });
  const who = () => fetch("who.txt").then((response) => response.text());
  const answers = Promise.all([one.evaluate(who), two.evaluate(who)]);
  const asked = async () =>
    (await reads(page)).filter((read) => read.path === "who.txt");
  await expect.poll(async () => (await asked()).length).toBe(2);
  expect(new Set((await asked()).map((read) => read.id)).size).toBe(1);

  await page.evaluate(() => window.__artifactApp?.release());

  expect(await answers).toEqual(["m1", "m2"]);
});

test("a replaced channel still delivers a slow file and drops a cancelled one", async ({
  page,
}) => {
  await boot(page);
  const frame = await openPage(page, "m1");
  // Every second piece waits, so both files are part way through.
  await page.evaluate(() => window.__artifactApp?.hold(1));
  await frame.evaluate(async () => {
    const cancellation = new AbortController();
    const gone = await fetch("gone.bin", { signal: cancellation.signal });
    await gone.body?.getReader().read();
    const kept = await fetch("kept.bin");
    window.__slow = {
      cancellation,
      kept: kept.arrayBuffer().then((body) => body.byteLength),
    };
  });
  const held = async () =>
    (await reads(page)).filter((read) => (read.offset ?? 0) > 0).length;
  await expect.poll(held).toBe(2);
  await frame.evaluate(() => window.__slow?.cancellation.abort());
  await expect
    .poll(async () => (await reads(page)).map((read) => read.kind))
    .toContain("cancel");
  const before = (await reads(page)).length;

  // Replaced while the slow piece is still unanswered, then answered.
  await page.evaluate(() => window.__artifactApp?.give("m1"));
  await expect.poll(held).toBe(3);
  await page.evaluate(() => window.__artifactApp?.release());

  expect(await frame.evaluate(() => window.__slow?.kept)).toBe(
    3 * 512 * 1024 + 7,
  );
  const after = (await reads(page)).slice(before);
  expect(after.map((read) => read.path)).not.toContain("gone.bin");
});

test("an `unavailable` with no `ack` before it is answered at once, asked once", async ({
  page,
}) => {
  await boot(page);
  const frame = await openPage(page, "m1");
  await page.evaluate(() => window.__artifactApp?.refuse("busy.txt"));

  // Shorter than the worker's wait for an `ack`.
  expect(
    await frame.evaluate(
      async () =>
        (await fetch("busy.txt", { signal: AbortSignal.timeout(4_000) }))
          .status,
    ),
  ).toBe(503);
  expect(
    (await reads(page)).filter((read) => read.path === "busy.txt"),
  ).toHaveLength(1);
});

test("a browser with no service workers says `unsupported`", async ({
  page,
}) => {
  // Lockdown Mode on an iPhone, and some private windows.
  await page.addInitScript(() => {
    Reflect.deleteProperty(Navigator.prototype, "serviceWorker");
  });
  await page.goto(fixture("artifact-pages"));

  await page.evaluate(() => window.__artifactApp?.boot("one"));

  await expect.poll(() => log(page)).toEqual(["starter-failed:unsupported"]);
});

test.describe("with service workers blocked", () => {
  test.use({ serviceWorkers: "block" });

  test("a worker that cannot be registered says `failed`", async ({ page }) => {
    await page.goto(fixture("artifact-pages"));

    await page.evaluate(() => window.__artifactApp?.boot("one"));

    await expect.poll(() => log(page)).toEqual(["starter-failed:failed"]);
  });
});

test.describe("in the real frame", () => {
  const frameOnScreen = (page: Page) =>
    page.locator('iframe[title="Artifact pages"]');
  const heading = (page: Page, name: string) =>
    page
      .frameLocator('iframe[title="Artifact pages"]')
      .getByRole("heading", { name });
  /** The starter's and the pages' messages to the app, oldest first. */
  const heard = (page: Page) => page.evaluate(() => window.__heard ?? []);

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const messages: string[] = [];
      window.__heard = messages;
      window.addEventListener("message", (event: MessageEvent) => {
        const data = event.data as { kind?: string; method?: string } | null;
        const name = data?.kind ?? data?.method;
        if (typeof name === "string") messages.push(name);
      });
    });
  });

  test("an artifact opens and a link leads to its second page", async ({
    page,
  }) => {
    await page.goto(fixture("artifact-pages-frame"));
    await expect(heading(page, "First page")).toHaveCSS(
      "color",
      "rgb(1, 2, 3)",
    );

    await page
      .frameLocator('iframe[title="Artifact pages"]')
      .getByRole("link")
      .click();

    await expect(heading(page, "Second page")).toBeVisible();
  });

  test("a page still loading when the browser throws the worker away comes up in a new frame", async ({
    page,
  }) => {
    await page.goto(`${fixture("artifact-pages-frame")}?hold`);
    await expect
      .poll(() => page.evaluate(() => window.__artifactFrame?.waiting() ?? 0))
      .toBeGreaterThan(0);
    await expect
      .poll(() => heard(page))
      .toContain("traycer/notifications/document-started");
    const first = await frameOnScreen(page).elementHandle();

    // What Safari does: the site's worker goes, with its pages open.
    const starter = page
      .frames()
      .find((frame) => frame.url().includes("starter.html"));
    if (starter === undefined) throw new Error("no starter frame");
    const devtools = await page.context().newCDPSession(starter);
    const { frameTree } = await devtools.send("Page.getFrameTree");
    const { storageKey } = await devtools.send(
      "Storage.getStorageKeyForFrame",
      {
        frameId: frameTree.frame.id,
      },
    );
    await devtools.send("Storage.clearDataForStorageKey", {
      storageKey,
      storageTypes: "service_workers",
    });

    await expect
      .poll(() => first.evaluate((frame) => frame.isConnected))
      .toBe(false);
    await page.evaluate(() => window.__artifactFrame?.release());
    await expect
      .poll(() => heard(page))
      .toContain("traycer/notifications/document-ready");
    await expect(heading(page, "First page")).toBeVisible();
  });
});

// Chrome asks the framing page's `frame-src` before the page's own
// `form-action 'none'`, and paints its error page over the frame.
test("a form that points off the site leaves the page where it is", async ({
  page,
}) => {
  await boot(page);
  await page.evaluate(() => window.__artifactApp?.onlyFramePages());
  await page.evaluate(() => window.__artifactApp?.openForms("m1"));
  const frame = page.frame({ name: "m1" });
  if (frame === null) throw new Error("no frame for m1");

  await frame.getByRole("button", { name: "Send out" }).click();
  await frame.getByRole("button", { name: "Handled" }).click();
  // The page's own handler ran first, and found nothing refused yet.
  await expect(frame.locator("#own")).toHaveAttribute("data-seen", "false");
  await frame.evaluate(() => document.forms[0].submit());
  await frame.getByRole("button", { name: "Close" }).click();
  await page.waitForTimeout(1_000);

  expect(frame.url()).toContain("/m/m1/forms.html");
  await expect(frame.locator("p")).toHaveText("hi");
});

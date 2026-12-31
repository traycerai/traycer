import { test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { settle, transcriptMounted } from "./support/chat-scroll-oracle";
const scroll = '[data-testid="chat-messages-scroll"]';
async function open(page) {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    fixture("chat-scroll-model") + "?line=windowed&dock=none&turns=152",
  );
  await page.waitForFunction(
    () =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.windowState()?.skeletonComplete === true,
  );
  await transcriptMounted(page);
  await settle(page, 8);
  await page.mouse.move(365, 305);
  await page.locator(scroll).evaluate((n) => {
    const w = window,
      p = w.__chatScrollProbe;
    let s, ref;
    for (
      let f = n[Object.keys(n).find((k) => k.startsWith("__reactFiber"))];
      f;
      f = f.return
    ) {
      for (let h = f.memoizedState; h; h = h.next) {
        const cur = h?.memoizedState?.current;
        if (cur?.scrollAdjustHandler) s = cur;
        if (cur?.scrollToEnd && cur?.scrollToIndex) ref = cur;
      }
    }
    w.a = { p, s, n, ref };
  });
}
import { installFrameReader } from "./support/painted-frames";
import { writeFileSync } from "node:fs";
async function instrument(page) {
  await installFrameReader(page);
  return await page.evaluate(() => {
    let { n, p, s, ref } = window.a;
    const trace = [];
    const get = () =>
      [...n.querySelectorAll("[data-row-key]")]
        .filter((x) => x.offsetHeight > 1)
        .sort(
          (a, b) =>
            a.getBoundingClientRect().top - b.getBoundingClientRect().top,
        );
    const top = (x) =>
      x.getBoundingClientRect().top - n.getBoundingClientRect().top;
    let sizes = [],
      t = performance.now(),
      watch,
      dest,
      earlier,
      later;
    const snap = (tag) => {
      let l = s.mvcpAnchorLock,
        c = s.scrollingTo;
      trace.push([
        tag,
        Math.round(performance.now() - t),
        n.scrollTop,
        n.scrollHeight - n.clientHeight,
        s.scroll,
        l?.id,
        l?.position,
        c?.targetOffset,
        c?.animated,
        c?.sourceAnchorLock?.id,
        s.scheduledWork.has("mvcpRecalculate"),
        p.mode(),
        p.readerMovedReports(),
        watch?.isConnected ? top(watch) : null,
        !!s.pendingScrollToEnd,
        !!s.readerAnchorCommitted,
        s.props.data.length,
        s.props.maintainVisibleContentPosition.data,
        s.listMoveTo,
        !!s.scrollReportIsClamp,
        s.props.data.filter((x) => x.kind === "hydrated").length,
      ]);
    };
    window.__inEveryFrame((frame, final) => {
      if (final) snap("paint");
    });
    for (let k of [
      "scroll",
      "legend-list-scroller-moved",
      "wheel",
      "scrollend",
    ])
      n.addEventListener(k, (e) => snap(k), { capture: true, passive: true });
    n.addEventListener("scroll", (e) => snap("after"));
    window.addEventListener("wheel", (e) => snap("armed"), { passive: true });
    const resize = (x, d, force = false) => {
      const key = x.dataset.rowKey;
      const before = x.offsetHeight;
      if (d > 0)
        x.style.paddingBottom =
          parseFloat(getComputedStyle(x).paddingBottom) + d + "px";
      else x.style.height = x.offsetHeight + d + "px";
      if (d < 0) x.style.overflow = "hidden";
      sizes.push([key, before, x.offsetHeight, x.isConnected]);
      if (force)
        ref.setItemSize(key, {
          width: x.offsetWidth,
          height: (s.sizes.get(key) ?? x.offsetHeight - d) + d,
        });
      snap("resize" + d);
    };
    const choose = (below = false) => {
      const all = get();
      watch = all.find((x) => top(x) + x.offsetHeight > 1);
      earlier = below
        ? all.find(
            (x) => top(x) > 50 && x.offsetHeight > 130 && x !== all.at(-1),
          )
        : all.findLast(
            (x) => top(x) + x.offsetHeight < 0 && x.offsetHeight > 130,
          );
      later = below ? all.at(-1) : all.at(-2);
      dest = all.at(-1);
      return all.map((x) => [
        x.dataset.rowKey,
        top(x),
        x.offsetHeight,
        s.sizes.get(x.dataset.rowKey),
      ]);
    };
    let count = s.props.data.length,
      lastH = n.scrollHeight;
    new MutationObserver(() => {
      if (s.props.data.length !== count) {
        count = s.props.data.length;
        snap("commit");
      }
      if (n.scrollHeight !== lastH) {
        lastH = n.scrollHeight;
        snap("range");
      }
    }).observe(n, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style"],
    });
    window.b = {
      sizes,
      n,
      p,
      s,
      ref,
      get,
      top,
      snap,
      resize,
      choose,
      trace,
      start() {
        trace.length = 0;
        t = performance.now();
        snap("start");
      },
      pair(g, force = false) {
        resize(later, g, force);
        resize(earlier, -60, force);
      },
      regrow(force = false) {
        resize(dest, 60, force);
      },
      stream() {
        for (let i = 0; i < 9; i++) p.grow();
        snap("stream");
      },
    };
    return [choose(), !!ref];
  });
}
// Serve this run's Vite output to the fixture without making network requests
// while the machine's network is changing. Leave other requests alone.
test.use({ trace: "off" });
test.beforeEach(async ({ page, baseURL }) => {
  const origin = new URL(baseURL);
  const root = "node_modules/.vite/browser-tests-" + origin.port + "-dist";
  await page.route(
    (url) =>
      url.origin === origin.origin &&
      (url.pathname === fixture("chat-scroll-model") ||
        /^\/assets\/[A-Za-z0-9_.-]+\.(js|woff2|css|wasm|png|svg|jpg|json)$/.test(
          url.pathname,
        )),
    (route) =>
      route.fulfill({ path: root + new URL(route.request().url()).pathname }),
  );
});

const label = "held";
const cases = ["one", "two", "three", "smooth", "hide", "instant"];
for (const kind of cases)
  for (const forced of [true, false])
    for (let i = 0; i < (forced ? 3 : 50); i++)
      test(kind + " " + forced + " " + i, async ({ page }, testInfo) => {
        test.setTimeout(20000);
        await open(page);
        let info = await instrument(page);
        let after;
        try {
          await page.evaluate(() => window.b.p.appendTurn());
          await nextFrames(page, 8);
          const ord = await page.evaluate(() => {
            const p = window.b.p,
              state = p.windowState();
            const tail = state.skeletonLength - 1;
            const ord =
              state.spans.find(
                (span) => span.fromOrdinal <= tail && tail < span.toOrdinal,
              ).fromOrdinal - 1;
            if (ord < 0) throw Error("no cold row");
            p.holdRanges();
            p.holdOrdinal(ord);
            return ord;
          });
          await page.waitForFunction(
            (wanted) =>
              window.b.p.frameLog().some((line) => {
                const match = /loadRange \S+ \[(\d+),(\d+)\]/.exec(line);
                return (
                  match &&
                  Number(match[1]) <= wanted &&
                  wanted <= Number(match[2])
                );
              }),
            ord,
            { timeout: 3000 },
          );
          after = await page.evaluate((kind) => {
            let b = window.b;
            let a = b.choose(kind === "three");
            b.start();
            return a;
          }, kind);
          if (kind === "smooth" || kind === "instant") {
            await page.mouse.wheel(0, -510);
            await page
              .locator("[data-chat-scroll-pill]")
              .waitFor({ state: "visible", timeout: 2500 });
            await nextFrames(page, 3);
          }
          await page.evaluate(
            ({ kind, forced, i }) => {
              const { s, p, snap, resize, stream, pair, n, ref, regrow } =
                window.b;
              const release = () => {
                snap("release");
                p.releaseRanges();
                snap("released");
              };
              const show = () => {
                snap("hiding");
                p.hide("collapse");
                snap("hidden");
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    p.show();
                    snap("show");
                  }),
                );
              };
              const change = () => {
                pair(kind === "one" || kind === "two" ? 30 : 90, forced);
                if (forced) s.triggerCalculateItemsInView();
                snap("change");
              };
              const run = () => {
                if (kind === "three") {
                  if (forced) {
                    n.addEventListener("wheel", change, {
                      once: true,
                      capture: true,
                      passive: true,
                    });
                    n.addEventListener(
                      "scroll",
                      function on() {
                        if (n.scrollHeight - n.clientHeight - n.scrollTop < 100)
                          return;
                        n.removeEventListener("scroll", on, true);
                        snap("captured");
                        release();
                      },
                      true,
                    );
                  } else {
                    setTimeout(change, 4 + (i % 18));
                    setTimeout(release, 12 + (i % 28));
                  }
                  return;
                }
                release();
                if (kind === "one" && forced) {
                  n.addEventListener("wheel", change, {
                    once: true,
                    capture: true,
                    passive: true,
                  });
                  return;
                }
                if (kind === "two" && forced) {
                  const before = n.scrollTop;
                  n.addEventListener(
                    "scroll",
                    function on() {
                      if (n.scrollTop >= before - 1) return;
                      n.removeEventListener("scroll", on, true);
                      snap("clamp");
                      regrow(true);
                      s.triggerCalculateItemsInView();
                      snap("grown");
                    },
                    true,
                  );
                }
                const act = () => {
                  change();
                  if (kind === "hide") show();
                  if (kind === "two" && !forced)
                    setTimeout(stream, 3 + (i % 27));
                };
                if (forced) {
                  let f = 0;
                  const tick = () => {
                    snap("wait");
                    if (s.mvcpAnchorLock || ++f > 6) {
                      act();
                      return;
                    }
                    requestAnimationFrame(tick);
                  };
                  requestAnimationFrame(tick);
                } else setTimeout(act, 3 + (i % 28));
              };
              if (kind === "smooth" || kind === "instant") {
                document.addEventListener(
                  kind === "smooth" ? "click" : "keydown",
                  () => {
                    snap("jump");
                    setTimeout(run, kind === "smooth" ? 70 + (i % 20) * 6 : 0);
                  },
                  { once: true, capture: true },
                );
              } else run();
            },
            { kind, forced, i },
          );
          if (kind === "smooth")
            await page
              .locator("[data-chat-scroll-pill]")
              .click({ timeout: 2000 });
          else if (kind === "instant") await page.keyboard.press("End");
          else if (kind === "one" || kind === "three")
            await page.mouse.wheel(0, kind === "one" ? -20 : -200);
          await nextFrames(
            page,
            kind === "smooth" || kind === "instant" ? 52 : 24,
          );
          await page.evaluate(() => {
            let b = window.b;
            b.snap("settled");
            b.p.startParagraphStream(40);
          });
          await nextFrames(page, 8);
          await page.evaluate(() => window.b.p.stopStream());
          await nextFrames(page, 14);
        } finally {
          const [trace, sizes] = await page.evaluate(() => {
            window.b.snap("final");
            return [window.b.trace, window.b.sizes];
          });
          writeFileSync(
            testInfo.outputPath(
              label + "-" + kind + "-" + Number(forced) + "-" + i + ".json",
            ),
            JSON.stringify({ info, after, trace, sizes }),
          );
        }
      });

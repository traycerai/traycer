import { test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { settle, transcriptMounted } from "./support/chat-scroll-oracle";
const scroll = '[data-testid="chat-messages-scroll"]';
async function open(page) {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    fixture("chat-scroll-model") + "?line=windowed&dock=none&turns=40",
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
    let t = performance.now(),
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
      if (d > 0)
        x.style.paddingBottom =
          parseFloat(getComputedStyle(x).paddingBottom) + d + "px";
      else x.style.height = x.offsetHeight + d + "px";
      if (d < 0) x.style.overflow = "hidden";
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
            (x) => top(x) > 120 && x.offsetHeight > 70 && x !== all.at(-1),
          )
        : all.findLast(
            (x) => top(x) + x.offsetHeight < 0 && x.offsetHeight > 70,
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
const label = "batch";
const cases = ["one", "two", "three", "hide", "smooth", "instant"];
for (const kind of cases)
  for (const forced of [false, true])
    for (let i = 0; i < (forced ? 3 : 50); i++)
      test(kind + " " + forced + " " + i, async ({ page }, testInfo) => {
        test.setTimeout(20000);
        await open(page);
        let info = await instrument(page);
        let after;
        try {
          await page.evaluate(() => window.b.p.appendTurn());
          await nextFrames(page, 6);
          after = await page.evaluate((kind) => {
            let b = window.b;
            let a = b.choose(kind === "three");
            b.start();
            return a;
          }, kind);
          if (kind === "one" || kind === "three") {
            await page.evaluate(
              ({ kind, forced, i }) => {
                const b = window.b,
                  { p, n, s, snap, pair } = b;
                const size = () => pair(kind === "one" ? 30 : 90, forced);
                const data = () => {
                  snap("beforeData");
                  p.appendTurn();
                  snap("data");
                };
                if (forced) {
                  n.addEventListener("wheel", size, {
                    once: true,
                    capture: true,
                    passive: true,
                  });
                  if (kind === "three")
                    n.addEventListener(
                      "scroll",
                      () => {
                        if (n.scrollTop < n.scrollHeight - n.clientHeight - 100)
                          data();
                      },
                      { once: true, capture: true },
                    );
                } else {
                  setTimeout(size, 4 + (i % 18));
                  if (kind === "three") setTimeout(data, 13 + (i % 22));
                }
              },
              { kind, forced, i },
            );
            await page.mouse.wheel(0, kind === "three" ? -200 : -20);
          } else if (kind === "two") {
            await page.evaluate(
              ({ forced, i }) => {
                const { n, snap, regrow, pair, s } = window.b;
                const limit = n.scrollHeight - n.clientHeight;
                function on(event) {
                  if (n.scrollTop >= limit - 1) return;
                  n.removeEventListener("scroll", on, true);
                  snap("clamp");
                  regrow(true);
                  s.triggerCalculateItemsInView();
                  snap("grown");
                }
                if (forced) n.addEventListener("scroll", on, true);
                pair(30, forced);
                if (forced) s.triggerCalculateItemsInView();
                else setTimeout(() => regrow(), 8 + (i % 21));
              },
              { forced, i },
            );
          } else if (kind === "hide") {
            await page.evaluate(
              async ({ forced, i }) => {
                const { p, snap, pair, s } = window.b;
                pair(90, forced);
                if (forced) s.triggerCalculateItemsInView();
                snap("hiding");
                p.hide("collapse");
                snap("hidden");
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => {
                    p.show();
                    snap("show");
                  }),
                );
              },
              { forced, i },
            );
          } else {
            await page.mouse.wheel(0, -510);
            await page
              .locator("[data-chat-scroll-pill]")
              .waitFor({ state: "visible", timeout: 2500 });
            await nextFrames(page, 3);
            await page.evaluate(
              ({ forced, kind, i }) => {
                const { p, n, s, snap, pair, stream } = window.b;
                const change = () => {
                  pair(90, forced);
                  if (forced) s.triggerCalculateItemsInView();
                  snap("larger");
                };
                const limit = n.scrollHeight - n.clientHeight;
                if (forced)
                  n.addEventListener(
                    "scroll",
                    function on() {
                      if (
                        n.scrollTop >=
                        limit - (kind === "instant" ? 1 : 65)
                      ) {
                        n.removeEventListener("scroll", on, true);
                        change();
                      }
                    },
                    true,
                  );
                document.addEventListener(
                  kind === "instant" ? "keydown" : "click",
                  () => {
                    snap("jump");
                    if (!forced)
                      setTimeout(
                        change,
                        kind === "instant" ? i % 40 : 100 + (i % 20) * 10,
                      );
                  },
                  { once: true, capture: true },
                );
              },
              { kind, forced, i },
            );
            if (kind === "instant") await page.keyboard.press("End");
            else
              await page
                .locator("[data-chat-scroll-pill]")
                .click({ timeout: 2000 });
            await nextFrames(page, 35);
          }
          await nextFrames(page, 17);
          await page.evaluate(() => {
            let b = window.b;
            b.snap("settled");
            b.stream();
          });
          await nextFrames(page, 16);
        } finally {
          const trace = await page.evaluate(() => {
            window.b.snap("final");
            return window.b.trace;
          });
          writeFileSync(
            testInfo.outputPath(
              label + "-" + kind + "-" + Number(forced) + "-" + i + ".json",
            ),
            JSON.stringify({ info, after, trace }),
          );
        }
      });

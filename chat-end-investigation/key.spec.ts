import { test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { settle, transcriptMounted } from "./support/chat-scroll-oracle";
const scroll = '[data-testid="chat-messages-scroll"]';
async function open(page, turns) {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    fixture("chat-scroll-model") + "?line=windowed&dock=none&turns=" + turns,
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
        s.scrollAdjustPadPx ?? 0,
        ref.getState().contentLength - n.clientHeight,
        dest?.isConnected
          ? dest.getBoundingClientRect().bottom -
            n.getBoundingClientRect().bottom
          : null,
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
      if (d < 0) x.style.boxSizing = "border-box";
      if (d < 0) x.style.overflow = "hidden";
      sizes.push([key, before, x.offsetHeight, x.isConnected]);
      if (force)
        ref.setItemSize(key, { width: x.offsetWidth, height: x.offsetHeight });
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
import { readFileSync } from "node:fs";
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

const label = "key";
const cases = [
  "control",
  "resize",
  "held",
  "race",
  "captured",
  "pad",
  "unpad",
  "pill",
  "hide",
  "regrow",
];
for (const kind of cases)
  for (
    let i = 0;
    i < (["control", "resize", "held", "race"].includes(kind) ? 50 : 5);
    i++
  )
    test(kind + " " + i, async ({ page }, testInfo) => {
      test.setTimeout(24000);
      await page.addInitScript(() => {
        window.addEventListener(
          "keydown",
          (e) => {
            if (e.key === "End") window.endPressed?.(e);
          },
          true,
        );
      });
      // Observe decisions without changing the return value of any branch.
      await page.route(
        /\/assets\/chat-timeline-follow-latch-[\w-]+\.js$/,
        async (route) => {
          const url = new URL(route.request().url());
          const src = readFileSync(
            "node_modules/.vite/browser-tests-" +
              url.port +
              "-dist" +
              url.pathname,
            "utf8",
          );
          const body = src
            .replace(
              "const tailBlock = tailBlockOf(list);\n\tconst lastRow = lastListRowTop(list);",
              'window.decisions?.push(["track",geometry.scrollTop,geometry.scrollHeight-geometry.clientHeight]);$&',
            )
            .replace(
              'if (met === "unreadable") {',
              'window.decisions?.push(["judge",met,geometry.scrollTop,geometry.scrollHeight-geometry.clientHeight,readerEndCandidateRef.current?.end?.targetContentEnd,readerEndCandidateRef.current?.stepPx]);$&',
            )
            .replace(
              "const noteReportAfterDeparture = import_react.useCallback((geometry) => {",
              '$&window.decisions?.push(["report",geometry.scrollTop,geometry.scrollHeight-geometry.clientHeight,readerDepartureScrollTopRef.current]);',
            )
            .replace(
              "if (endMetDepartedReader(geometry) && (!evaluatingHeldReaderRef.current || departureAwaitsReportRef.current !== null || armAwaitsScrollAway(armedReaderDepartureRef.current))) {",
              '$&window.decisions?.push(["retain",geometry.scrollTop,geometry.scrollHeight-geometry.clientHeight,readerDepartureScrollTopRef.current]);',
            );
          await route.fulfill({ contentType: "text/javascript", body });
        },
      );
      await open(page, ["held", "race", "captured"].includes(kind) ? 152 : 40);
      const info = await instrument(page);
      let after;
      try {
        await page.evaluate(() => window.b.p.appendTurn());
        await nextFrames(page, 6);
        if (["held", "race", "captured"].includes(kind)) {
          const ord = await page.evaluate(() => {
            const p = window.b.p,
              state = p.windowState(),
              tail = state.skeletonLength - 1;
            const ord =
              state.spans.find(
                (span) => span.fromOrdinal <= tail && tail < span.toOrdinal,
              ).fromOrdinal - 1;
            p.holdRanges();
            p.holdOrdinal(ord);
            return ord;
          });
          await page.waitForFunction(
            (wanted) =>
              window.b.p.frameLog().some((line) => {
                const m = /loadRange \S+ \[(\d+),(\d+)\]/.exec(line);
                return m && Number(m[1]) <= wanted && wanted <= Number(m[2]);
              }),
            ord,
            { timeout: 4000 },
          );
        }
        after = await page.evaluate(
          ({ kind, i }) => {
            const {
              s,
              p,
              snap,
              resize,
              stream,
              pair,
              n,
              ref,
              regrow,
              choose,
              start,
            } = window.b;
            const a = choose();
            start();
            window.decisions = [];
            if (kind === "race" || kind === "captured") {
              p.releaseRanges();
              snap("release");
              const change = () => {
                pair(30, kind === "captured");
                if (kind === "captured") s.triggerCalculateItemsInView();
                snap("change");
              };
              if (kind === "captured")
                n.addEventListener("wheel", change, {
                  once: true,
                  capture: true,
                  passive: true,
                });
              else setTimeout(change, 5 + (i % 50));
              return a;
            }
            if (kind === "hide") {
              pair(90);
              p.hide("collapse");
              snap("hidden");
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  p.show();
                  snap("show");
                }),
              );
              return a;
            }
            if (kind === "regrow") {
              pair(30);
              setTimeout(() => regrow(), 17);
              return a;
            }
            window.endPressed = (e) => {
              window.decisions.push(["End"]);
              snap(e.isTrusted ? "trusted" : "forced");
              if (kind === "resize") setTimeout(() => pair(90), i % 39);
              queueMicrotask(() => snap("micro"));
            };
            if (["pad", "unpad", "pill"].includes(kind)) {
              p.holdRanges();
              let padded = false,
                done = false;
              const attempt = () => {
                if (done) return;
                const pad = s.scrollAdjustPadPx ?? 0;
                if (pad > 1) padded = true;
                if (!padded || (kind === "unpad") !== pad < 1) return;
                const remaining =
                  ref.getState().contentLength - n.clientHeight - n.scrollTop;
                if (
                  remaining < 100 ||
                  !document.querySelector("[data-chat-scroll-pill]")
                )
                  return;
                done = true;
                snap("fire");
                if (kind === "pill")
                  document.querySelector("[data-chat-scroll-pill]").click();
                else
                  n.dispatchEvent(
                    new KeyboardEvent("keydown", {
                      key: "End",
                      code: "End",
                      bubbles: true,
                      cancelable: true,
                    }),
                  );
                snap("sent");
              };
              new MutationObserver(attempt).observe(n, {
                subtree: true,
                attributes: true,
                attributeFilter: ["style"],
                childList: true,
              });
            }
            return a;
          },
          { kind, i },
        );
        if (kind === "race" || kind === "captured")
          await page.mouse.wheel(0, -20);
        else if (kind !== "hide" && kind !== "regrow") {
          await page.mouse.wheel(0, -510);
          await page
            .locator("[data-chat-scroll-pill]")
            .waitFor({ state: "visible", timeout: 2500 });
          await nextFrames(page, 3);
          if (kind === "control" || kind === "resize" || kind === "held")
            await page.keyboard.press("End");
          else
            await page.evaluate(() => {
              window.b.snap("release");
              window.b.p.releaseRanges();
            });
        }
        await nextFrames(page, 42);
        await page.evaluate(() => {
          let b = window.b;
          b.snap("settled");
          b.stream();
        });
        await nextFrames(page, 18);
        await page.evaluate(() => {
          let b = window.b;
          b.snap("check");
          b.p.startParagraphStream(40);
        });
        await nextFrames(page, 8);
        await page.evaluate(() => window.b.p.stopStream());
        await nextFrames(page, 20);
      } finally {
        const [trace, sizes, decisions] = await page.evaluate(() => {
          window.b.snap("final");
          return [window.b.trace, window.b.sizes, window.decisions];
        });
        writeFileSync(
          testInfo.outputPath(label + "-" + kind + "-0-" + i + ".json"),
          JSON.stringify({ info, after, trace, sizes, decisions }),
        );
      }
    });

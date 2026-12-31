import { test } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames";
import { transcriptMounted } from "./support/chat-scroll-oracle";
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
// For forced trials insert an older message in the chat's real row array.
// Leave the virtualizer, measurements, scroll handlers and follow latch intact.
async function addPrepend(page) {
  await page.route(
    /\/assets\/(chat-timeline|chat-scroll-model-windowed)-[\w-]+\.js$/,
    async (route) => {
      const url = new URL(route.request().url());
      const body = readFileSync(
        "node_modules/.vite/browser-tests-" + url.port + "-dist" + url.pathname,
        "utf8",
      )
        .replace(
          "const drawDistance = useOpeningDrawDistance(openingTail);",
          `
      const [extra,setExtra] = import_react.useState(null);
      window.prependChatRow = () => window.syncChat(()=>{
        const model = inputRows.find(r=>r.kind==='hydrated'&&r.model.role==='user') || inputRows.find(r=>r.kind==='hydrated')
        setExtra({...model,key:"older-test-message",model:{...model.model,id:"older-test-message"}})
      });
      const allRows=import_react.useMemo(()=>extra?[extra,...inputRows]:inputRows,[extra,inputRows]);
      if(extra){inputRows=allRows;rowIndex=void 0}
      $&`,
        )
        .replace(
          "mountNow: () => setBlank(false),",
          "sync: (window.syncChat=import_react_dom.flushSync), $&",
        );
      await route.fulfill({ body, contentType: "text/javascript" });
    },
  );
}
const SCROLL = '[data-testid="chat-messages-scroll"]';
const order = ["plain", "frame", "report", "content", "expiry", "data"];
async function trial(page, action, grow, i, forced, out) {
  // Count the list's own size passes, including ones resolved inside a commit.
  await page.route(/\/assets\/react-[\w-]+\.js$/, async (route) => {
    const url = new URL(route.request().url());
    const src = readFileSync(
      "node_modules/.vite/browser-tests-" + url.port + "-dist" + url.pathname,
      "utf8",
    );
    const body = src
      .replace(
        /function prepareMVCP\(ctx,[^{]+\{/,
        '$&window.listSample?.("prepare",ctx.state);',
      )
      .replace(
        "state.mvcpDeferredBaseline = getDeferredSizePassBaseline(ctx);",
        '$&window.listSample?.("schedule",state);',
      )
      .replace(
        "state.lastNativeScroll = newScroll;",
        '$&window.listSample?.("native",state);',
      )
      .replace(
        /const pendingEnd = scrollingTo && state.mvcpAnchorLock \? deferredEndPass\(ctx\) : (?:void 0|undefined);/,
        '$&if(pendingEnd)window.listSample?.("accepted",state);',
      );
    await route.fulfill({ body, contentType: "text/javascript" });
  });
  if (forced) await addPrepend(page);
  if (action === "pill") await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() =>
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "End") window.launch?.();
      },
      true,
    ),
  );
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    fixture("chat-scroll-model") +
      "?line=windowed&dock=none&turns=40" +
      (action === "open" ? "&mountLater=1" : ""),
  );
  await page.waitForFunction(
    () => window.__chatScrollProbe?.windowState()?.skeletonComplete === true,
  );
  if (action !== "open") await transcriptMounted(page);
  if (action === "pill" || action === "end") {
    await page.mouse.move(365, 305);
    await page.mouse.wheel(0, -210);
    await page
      .locator("[data-chat-scroll-pill]")
      .waitFor({ state: "visible", timeout: 3500 });
    await nextFrames(page, 3);
  }
  await installFrameReader(page);
  await page.evaluate(
    ({ action, grow, i, forced, SCROLL, order }) => {
      const p = window.__chatScrollProbe,
        trace = [],
        sizes = [],
        events = [],
        frames = [],
        fail = [];
      let n,
        s,
        ref,
        t = performance.now(),
        stopped = false,
        launched = false,
        changed = false,
        observer;
      const clock = () => Math.round(performance.now() - t);
      const samples = [];
      window.listSample = (tag, state) => {
        const c = state.scrollingTo,
          l = state.mvcpAnchorLock;
        samples.push([
          tag,
          clock(),
          !!l,
          !!c,
          !!c?.animated,
          !!c?.isInitialScroll,
          !!c?.sourceAnchorLock,
          !!state.mvcpDeferredSizePassRunning ||
            state.scheduledWork.has("mvcpRecalculate"),
          c?.index === state.props.data.length - 1 && c.viewPosition === 1,
          Math.abs(state.scroll - c?.targetOffset) <= 1,
        ]);
      };
      const row = (key) => n.querySelector('[data-row-key="' + key + '"]');
      const top = (x) =>
        x.getBoundingClientRect().top - n.getBoundingClientRect().top;
      function snap(tag) {
        if (!n || stopped) return;
        let l = s.mvcpAnchorLock,
          c = s.scrollingTo;
        const tail = s.props.data.at(-1)?.key,
          end = row(tail);
        const rec = [
          tag,
          clock(),
          n.scrollTop,
          n.scrollHeight - n.clientHeight,
          s.scroll,
          s.scrollAdjustPadPx ?? 0,
          p.mode(),
          l?.id,
          c?.targetOffset,
          c?.animated,
          !!c?.isInitialScroll,
          !!c?.sourceAnchorLock,
          s.scheduledWork.has("mvcpRecalculate"),
          tail,
          end
            ? end.getBoundingClientRect().bottom -
              n.getBoundingClientRect().bottom
            : null,
          s.props.maintainVisibleContentPosition.data,
          n.clientHeight,
          !!s.pendingScrollToEnd,
          !!s.readerAnchorCommitted,
        ];
        trace.push(rec);
        if (tag === "paint") frames.push(rec);
      }
      function attach() {
        if (n) return true;
        const el = document.querySelector(SCROLL);
        if (!el) return false;
        for (
          let f = el[Object.keys(el).find((k) => k.startsWith("__reactFiber"))];
          f;
          f = f.return
        ) {
          for (let h = f.memoizedState; h; h = h.next) {
            const cur = h?.memoizedState?.current;
            if (cur?.scrollAdjustHandler) s = cur;
            if (cur?.scrollToEnd && cur?.scrollToIndex) ref = cur;
          }
        }
        if (!s || !ref) return false;
        n = el;
        n.addEventListener("scroll", () => snap("report"), true);
        n.addEventListener("scroll", () => snap("reported"));
        n.addEventListener("legend-list-scroller-moved", () => snap("write"));
        snap("attach");
        return true;
      }
      const stopFrame = window.__inEveryFrame((frame, last) => {
        if (last && attach()) snap("paint");
      });
      function change(x, delta, immediate) {
        const before = x.offsetHeight,
          key = x.dataset.rowKey;
        const y = top(x);
        x.style.boxSizing = "border-box";
        x.style.height = before + delta + "px";
        x.style.overflow = "hidden";
        const now = x.offsetHeight;
        sizes.push([clock(), key, y, before, now]);
        if (immediate)
          ref.setItemSize(key, { width: x.offsetWidth, height: now });
      }
      function select() {
        if (!attach()) return;
        const rows = [...n.querySelectorAll("[data-row-key]")]
          .filter((x) => x.offsetHeight > 0)
          .sort((a, b) => top(a) - top(b));
        const above = rows.findLast(
          (x) => top(x) + x.offsetHeight <= 0 && x.offsetHeight >= 135,
        );
        const below = rows.findLast(
          (x) => top(x) > 0 && x !== rows.at(-1) && x.offsetHeight > 40,
        );
        if (above && below && row(s.props.data.at(-1)?.key))
          return { above, below };
      }
      function changePair(immediate) {
        const pair = select();
        if (!pair) return false;
        const { above, below } = pair;
        snap("before");
        if (grow) change(below, 30, immediate);
        else if (immediate && order !== "report") {
          change(below, 10, true);
          change(below, -10, true);
        }
        change(above, -60, immediate);
        changed = true;
        snap("changed");
        return true;
      }
      function natural() {
        if (stopped) return;
        if (!changePair(false)) requestAnimationFrame(natural);
      }
      function stream() {
        events.push(["stream", clock()]);
        p.grow();
        p.startStream(32);
        setTimeout(() => {
          p.stopStream();
          events.push(["stop", clock()]);
        }, 245);
      }
      async function force() {
        const frame = () => new Promise(requestAnimationFrame);
        for (let j = 0; j < 40; j++) {
          await frame();
          if (
            select() &&
            Math.abs(n.scrollHeight - n.clientHeight - n.scrollTop) <= 1 &&
            !s.scrollingTo &&
            !s.pendingScrollToEnd &&
            !s.scheduledWork.has("mvcpRecalculate")
          )
            break;
        }
        snap("pre");
        window.prependChatRow();
        snap("prepend");
        if (order !== "report")
          for (let j = 0; j < 5 && s.scrollAdjustPadPx; j++) await frame();
        s.scheduledWork.cancel("renderRangeProjection");
        void ref.scrollToIndex({
          index: s.props.data.length - 1,
          animated: false,
        });
        snap("issue");
        if (!changePair(true)) throw Error("missing forced rows");
        if (!["frame", "data"].includes(order)) s.triggerCalculateItemsInView();
        if (order === "expiry" && s.mvcpAnchorLock)
          s.mvcpAnchorLock.expiresAt = 0;
        if (order === "report") n.dispatchEvent(new Event("scroll"));
        if (order === "content") window.syncChat(() => p.grow());
        if (order === "data") window.syncChat(() => p.appendTurn());
        snap("forced");
        stream();
      }
      function launch() {
        if (launched) return;
        launched = true;
        t = performance.now();
        attach();
        snap("launch");
        if (action === "open") p.mountNow();
        if (action === "send") {
          p.send("One more question");
          p.hostAccept();
          p.assistantStarts();
        }
        if (forced) {
          force().catch((e) => fail.push(String(e)));
          return;
        }
        // Independent browser timers cover the landing and streaming updates.
        setTimeout(stream, i % 13);
        setTimeout(natural, (i * 7) % 73);
      }
      window.launch = launch;
      window.take = () => {
        snap("end");
        stopped = true;
        stopFrame();
        p.stopStream();
        return {
          action,
          grow,
          i,
          forced,
          order,
          trace,
          sizes,
          events,
          samples,
          fail,
          launched,
          changed,
        };
      };
      if (action === "pill")
        window.addEventListener("click", launch, { once: true, capture: true });
      else if (action !== "end") launch();
    },
    { action, grow, i, forced, SCROLL, order: order[i % order.length] },
  );
  if (action === "pill")
    await page.locator("[data-chat-scroll-pill]").click({ timeout: 3500 });
  if (action === "end") await page.keyboard.press("End");
  await page.waitForFunction(() => window.take !== undefined, undefined, {
    timeout: 3000,
  });
  await nextFrames(page, forced ? 42 : 30);
  await page.evaluate(() => {
    window.__chatScrollProbe.stopStream();
    for (let j = 0; j < 8; j++) window.__chatScrollProbe.grow();
  });
  await nextFrames(page, 14);
  const result = await page.evaluate(() => window.take());
  writeFileSync(out, JSON.stringify(result));
  if (result.fail.length || !result.changed)
    throw Error(
      JSON.stringify([action, result.fail, result.events, result.sizes]),
    );
}
for (const forced of [false, true])
  for (const action of ["open", "send", "end", "pill"])
    for (const grow of [false, true])
      for (let i = 0; i < (forced ? 6 : 50); i++) {
        test(
          [forced ? "forced" : "natural", action, Number(grow), i].join(" "),
          async ({ page }, testInfo) => {
            test.setTimeout(22000);
            await trial(
              page,
              action,
              grow,
              i,
              forced,
              testInfo.outputPath("run.json"),
            );
          },
        );
      }

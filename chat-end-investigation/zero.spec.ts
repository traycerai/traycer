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
        url.pathname === fixture("legend-list-deferred-size-lock") ||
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
      window.replaceChatRow = (structural) => window.syncChat(()=>{
        setExtra(prev=>{
          const key=structural?"older-test-replacement":prev.key;
          return {...prev,key,model:{...prev.model,id:key}}
        })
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
for (const order of ["frame", "plain", "content"])
  for (const growth of ["native", "after-frame"]) {
    for (let trial = 0; trial < 3; trial++)
      test(
        "three rows " + trial + " " + order + " " + growth,
        async ({ page }, info) => {
          await page.route(
            /\/assets\/legend-list-deferred-size-lock-[\w-]+\.js$/,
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
                  "INITIAL_ROWS = Array.from({ length: 60 }",
                  "INITIAL_ROWS = Array.from({ length: 3 }",
                )
                .replace(
                  /(INITIAL_ROWS = Array.from\([\s\S]*?height:) 100,/,
                  "$1 index === 0 ? 1000 : 100,",
                );
              await route.fulfill({ body, contentType: "text/javascript" });
            },
          );
          await page.goto(
            fixture("legend-list-deferred-size-lock") + "?height=400&draw=1500",
          );
          const list = page.locator("[data-testid=list]");
          await page.waitForFunction(
            () =>
              window.__listView?.() &&
              document.querySelector('[data-row="row-2"]'),
          );
          await nextFrames(page, 4);
          await list.evaluate((n) => (n.scrollTop = n.scrollHeight));
          await nextFrames(page, 5);
          const r = await list.evaluate(
            async (n, { order, growth }) => {
              const frame = () => new Promise(requestAnimationFrame);
              let s;
              for (
                let f =
                  n[Object.keys(n).find((k) => k.startsWith("__reactFiber"))];
                f;
                f = f.return
              )
                for (let h = f.memoizedState; h; h = h.next)
                  if (h.memoizedState?.current?.scrollAdjustHandler)
                    s = h.memoizedState.current;
              const t = performance.now(),
                trace = [];
              let c;
              const snap = (tag) =>
                trace.push([
                  tag,
                  Math.round(performance.now() - t),
                  n.scrollTop,
                  n.scrollHeight - n.clientHeight,
                  s.scroll,
                  s.scrollingTo?.targetOffset,
                  s.mvcpAnchorLock?.id,
                  s.scheduledWork.has("mvcpRecalculate"),
                  s.positions[2],
                  s.scrollPending,
                  !!c && s.scrollingTo === c,
                  c?.targetOffset,
                ]);
              const m = window.__measureRowNow;
              snap("setup");
              window.__hydrate({ index: 1, height: 100, parts: [] });
              s.scheduledWork.cancel("renderRangeProjection");
              const done = window.__scrollToIndex(2);
              c = s.scrollingTo;
              snap("placed");
              n.addEventListener("legend-list-scroller-moved", () =>
                snap("write"),
              );
              n.addEventListener("scroll", () => snap("reported"));
              // Prime the deferred size frame with a growth and undo it. A lone shrink
              // at the end can be synchronous and is a separate control.
              if (order !== "sync") {
                m(1, 110);
                m(1, 100);
              }
              m(0, 110);
              snap("sized");
              if (order === "plain" || order === "content")
                s.triggerCalculateItemsInView();
              if (order === "content") window.__contentCommit();
              if (order === "report") n.dispatchEvent(new Event("scroll"));
              snap("pass");
              if (s.scheduledWork.has("mvcpRecalculate")) await frame();
              snap("short");
              if (growth === "after-report")
                n.dispatchEvent(new Event("scroll"));
              if (growth === "after-frame") await frame();
              if (
                growth === "native" &&
                !trace.some((x) => x[0] === "reported" && x[2] === 0)
              )
                await Promise.race([
                  new Promise((resolve) =>
                    n.addEventListener("scroll", resolve, { once: true }),
                  ),
                  frame().then(frame),
                ]);
              snap("before-grow");
              m(2, 300);
              snap("grow");
              for (let j = 0; j < 5; j++) {
                await frame();
                snap("paint");
              }
              await done;
              await frame();
              snap("end");
              return { order, growth, trace };
            },
            { order, growth },
          );
          writeFileSync(info.outputPath("tiny.json"), JSON.stringify(r));
          if (
            r.trace[1][2] !== 800 ||
            r.trace[1][5] !== 800 ||
            !r.trace[1][6] ||
            r.trace[1][8] !== 1100
          )
            throw Error(JSON.stringify(r.trace.slice(0, 4)));
        },
      );
  }

for (const mode of [
  "natural-send",
  "natural-stream",
  "forced-frame",
  "forced-content",
  "forced-report",
])
  for (let i = 0; i < (mode.startsWith("natural") ? 10 : 2); i++) {
    test("short chat " + mode + " " + i, async ({ page }, info) => {
      const forced = mode.startsWith("forced");
      if (forced) await addPrepend(page);
      await page.route(/\/assets\/react-[\w-]+\.js$/, async (route) => {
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
            /const pendingEnd = scrollingTo && state.mvcpAnchorLock \? deferredEndPass\(ctx\) : (?:void 0|undefined);/,
            '$&if(pendingEnd)window.probeShort?.("accepted");',
          )
          .replace(
            "state.scroll += positionDiff;",
            '$&window.probeShort?.("adjusted");',
          );
        await route.fulfill({ body, contentType: "text/javascript" });
      });
      await page.setViewportSize({ width: 900, height: 1000 });
      await page.goto(
        fixture("chat-scroll-model") + "?line=windowed&dock=none&turns=1",
      );
      await transcriptMounted(page);
      await nextFrames(page, 6);
      await installFrameReader(page);
      const result = await page.locator(SCROLL).evaluate(
        async (n, { mode, forced, i }) => {
          let s, ref, c;
          const p = window.__chatScrollProbe;
          for (
            let f = n[Object.keys(n).find((k) => k.startsWith("__reactFiber"))];
            f;
            f = f.return
          )
            for (let h = f.memoizedState; h; h = h.next) {
              const cur = h.memoizedState?.current;
              if (cur?.scrollAdjustHandler) s = cur;
              if (cur?.scrollToEnd && cur?.scrollToIndex) ref = cur;
            }
          const frame = () => new Promise(requestAnimationFrame);
          const start = performance.now(),
            trace = [];
          const row = (key) => n.querySelector('[data-row-key="' + key + '"]');
          const snap = (tag) => {
            const tail = row(s.props.data.at(-1).key);
            trace.push([
              tag,
              Math.round(performance.now() - start),
              n.scrollTop,
              n.scrollHeight - n.clientHeight,
              s.scroll,
              s.scrollingTo?.targetOffset,
              s.mvcpAnchorLock?.id,
              s.scheduledWork.has("mvcpRecalculate"),
              s.positions[s.props.data.length - 1],
              s.scrollPending,
              !!c && s.scrollingTo === c,
              c?.targetOffset,
              p.mode(),
              tail
                ? tail.getBoundingClientRect().bottom -
                  n.getBoundingClientRect().bottom
                : null,
              s.scrollingTo?.animated,
              !!s.scrollingTo?.isInitialScroll,
              s.scrollAdjustPadPx,
            ]);
          };
          window.probeShort = snap;
          const setHeight = (x, height, direct) => {
            x.style.boxSizing = "border-box";
            x.style.height = height + "px";
            x.style.overflow = "hidden";
            if (direct)
              ref.setItemSize(x.dataset.rowKey, {
                height: x.offsetHeight,
                width: x.offsetWidth,
              });
          };
          const first = s.props.data[0].key;
          const old = row(first).offsetHeight;
          snap("small");
          if (forced) {
            window.prependChatRow();
            for (let j = 0; j < 12; j++) await frame();
          }
          setHeight(row(first), 1300, false);
          for (let j = 0; j < 20; j++) await frame();
          const stop = window.__inEveryFrame((f, final) => {
            if (final) snap("paint");
          });
          n.addEventListener("legend-list-scroller-moved", () => snap("write"));
          n.addEventListener("scroll", () => snap("reported"));
          snap("tall");
          if (forced) {
            window.replaceChatRow(true);
            for (let j = 0; j < 6 && s.scrollAdjustPadPx; j++) await frame();
            s.scheduledWork.cancel("renderRangeProjection");
            void ref.scrollToIndex({
              index: s.props.data.length - 1,
              animated: false,
            });
            c = s.scrollingTo;
            snap("placed");
            const last = row(s.props.data.at(-1).key),
              h = last.offsetHeight;
            setHeight(last, h + 10, true);
            setHeight(last, h, true);
            setHeight(row(first), old, true);
            snap("sized");
            if (mode === "forced-content") {
              s.triggerCalculateItemsInView();
              window.replaceChatRow(false);
            }
            if (mode === "forced-report") n.dispatchEvent(new Event("scroll"));
            if (s.scheduledWork.has("mvcpRecalculate")) await frame();
            for (
              let j = 0;
              j < 25 &&
              (n.scrollHeight > n.clientHeight ||
                s.positions[s.props.data.length - 1] >= n.clientHeight);
              j++
            )
              await frame();
            if (
              n.scrollHeight > n.clientHeight ||
              s.positions[s.props.data.length - 1] >= n.clientHeight
            ) {
              snap("no-collapse");
              stop();
              window.probeShort = null;
              return { mode, trace, old };
            }
            snap("short");
            if (i % 2) await frame();
            snap("before-grow");
            setHeight(last, h + 1100, true);
            snap("grow");
          } else {
            if (mode === "natural-send") {
              p.send("Short question");
              p.hostAccept();
              p.assistantStarts();
            } else p.grow();
            await new Promise((resolve) => setTimeout(resolve, i * 7));
            c = s.scrollingTo;
            snap("placed");
            setHeight(row(first), old, false);
            snap("sized");

            for (
              let j = 0;
              j < 25 &&
              (n.scrollHeight > n.clientHeight ||
                s.positions[s.props.data.length - 1] >= n.clientHeight);
              j++
            )
              await frame();
            if (
              n.scrollHeight > n.clientHeight ||
              s.positions[s.props.data.length - 1] >= n.clientHeight
            ) {
              snap("no-collapse");
              stop();
              window.probeShort = null;
              return { mode, trace, old };
            }
            snap("short");
            if (i % 2) await frame();
            snap("before-grow");
            const last = row(s.props.data.at(-1).key);
            setHeight(last, last.offsetHeight + 1100, false);
            snap("grow");
          }
          for (let j = 0; j < 20; j++) await frame();
          snap("end");
          stop();
          window.probeShort = null;
          return { mode, trace, old };
        },
        { mode, forced, i },
      );
      writeFileSync(info.outputPath("tiny-chat.json"), JSON.stringify(result));
      if (result.trace.at(-1)[0] === "no-collapse")
        throw Error("Range still positive");
    });
  }

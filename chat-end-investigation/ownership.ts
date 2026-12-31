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
      (url.pathname === fixture("legend-list-deferred-size-lock") ||
        /^\/assets\/[A-Za-z0-9_.-]+\.(js|woff2|css|wasm|png|svg|jpg|json)$/.test(
          url.pathname,
        )),
    (route) =>
      route.fulfill({ path: root + new URL(route.request().url()).pathname }),
  );
});
for (const release of ["content", "expiry"])
  for (const timing of ["reported", "live", "cancel", "replace", "timer"])
    test("review delta " + release + " " + timing, async ({ page }) => {
      await page.route(/\/assets\/react-[\w-]+\.js$/, async (route) => {
        const url = new URL(route.request().url());
        const src = readFileSync(
          "node_modules/.vite/browser-tests-" +
            url.port +
            "-dist" +
            url.pathname,
          "utf8",
        );
        const body = src.replace(
          /if \(end && \(state.mvcpAnchorLock !== liveLock/,
          "if(end)window.beforeApply?.(end.node);$&",
        );
        await route.fulfill({ body, contentType: "text/javascript" });
      });
      await open(page);
      await writeScrollTop(page, "end");
      await viewSettled(page);
      const result = await page.locator(SCROLLER).evaluate(
        async (n, { release, timing }) => {
          let used = 0,
            writes = [],
            state;
          for (
            let f = n[Object.keys(n).find((k) => k.startsWith("__reactFiber"))];
            f;
            f = f.return
          ) {
            for (let h = f.memoizedState; h; h = h.next)
              if (h.memoizedState?.current?.scrollAdjustHandler)
                state = h.memoizedState.current;
          }
          const frame = () => new Promise(requestAnimationFrame);
          window.__structuralPrepend();
          while (n.scrollHeight - n.clientHeight > 5700) await frame();
          window.__cancelRangeProjection();
          const done = window.__scrollToIndex(60);
          n.addEventListener("legend-list-scroller-moved", () =>
            writes.push(n.scrollTop),
          );
          window.__measureRowNow(58, 190);
          window.__measureRowNow(55, 40);
          if (timing === "timer") state.scrollHistory.length = 0;
          window.__plainListLayout();
          let replacement;
          window.beforeApply = (node) => {
            window.beforeApply = null;
            used++;
            if (timing === "timer") return;
            if (timing === "replace") {
              replacement = window.__scrollToIndex(40);
              return;
            }
            if (timing === "cancel") window.__cancelListCommand();
            n.scrollTop = 5500;
            if (timing === "reported") n.dispatchEvent(new Event("scroll"));
          };
          if (release === "expiry") window.__expireListLock();
          else window.__contentCommit();
          await done;
          await replacement;
          for (let i = 0; i < 5; i++) await frame();
          return {
            used,
            writes,
            top: n.scrollTop,
            pending: state.scheduledWork.has("mvcpRecalculate"),
            offsets: window.__publicOffsets,
          };
        },
        { release, timing },
      );
      console.log("DELTA", release, timing, JSON.stringify(result));
      expect(result.used).toBe(1);
      expect(result.top).toBe(
        timing === "timer" ? 5730 : timing === "replace" ? 4000 : 5500,
      );
    });

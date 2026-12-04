import { createServer } from "node:http";

const body = `<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>T7 scroll travel fixture</title>
<style>
html,body {margin:0;scroll-behavior:auto;overscroll-behavior:none;overflow-anchor:none}
body {min-height:16000px;background:repeating-linear-gradient(#f4f7fb 0 148px,#889ab0 148px 150px);font:16px system-ui}
output {position:fixed;top:8px;left:8px;padding:5px 8px;background:#fff;color:#17335a;pointer-events:none}
</style>
<output id="offset">Starting…</output>
<script>
history.scrollRestoration = "manual";
const row = new URL(location.href).searchParams.get("row") ?? "default";
const startAt = 3200;
let timer;
let wheelCount = 0;
let wheelDy = 0;
let minY = Infinity;
let maxY = -Infinity;
const offset = document.querySelector("#offset");
function sample() {
  minY = Math.min(minY, scrollY);
  maxY = Math.max(maxY, scrollY);
  offset.textContent = row + " | y=" + scrollY + " | delta=" + (scrollY - startAt);
}
function record(stage) {
  sample();
  const extent = document.documentElement.scrollHeight - innerHeight;
  const payload = {stage,row,t:Date.now(),startAt,y:scrollY,delta:scrollY-startAt,
    extent,minY,maxY,wheelCount,wheelDy,dpr:devicePixelRatio,viewportHeight:innerHeight};
  navigator.sendBeacon("/measure", JSON.stringify(payload));
}
function settle() {
  clearTimeout(timer);
  timer=setTimeout(() => record("settled"), 450);
}
addEventListener("load", () => {
  scrollTo(0,startAt);
  record("baseline");
  addEventListener("scroll", () => { sample(); settle(); }, {passive:true});
  addEventListener("wheel", event => { wheelCount++; wheelDy+=event.deltaY; settle(); }, {passive:true});
});
</script></html>`;

createServer((req, res) => {
  if (req.method === "POST" && req.url === "/measure") {
    let raw = "";
    req.on("data", chunk => {
      raw += chunk;
      if (raw.length > 4096) req.destroy();
    });
    req.on("end", () => {
      try {
        const event = JSON.parse(raw);
        console.info("TRAYCER_DRAG " + JSON.stringify({ ...event, stage: "page_" + event.stage }));
        res.writeHead(204).end();
      } catch {
        res.writeHead(400).end();
      }
    });
    return;
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method !== "GET" || url.pathname !== "/") {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {"content-type":"text/html; charset=UTF-8","cache-control":"no-store"}).end(body);
}).listen(5186,"127.0.0.1",() => console.info("scroll fixture on 127.0.0.1:5186"));

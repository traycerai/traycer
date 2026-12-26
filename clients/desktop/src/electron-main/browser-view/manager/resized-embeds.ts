import type { WebFrameMain } from "electron";
import { z } from "zod";
import type { BrowserResizedEmbeds } from "@traycer/protocol/host/browser/contracts";
import { PRELOAD_WORLD_ID } from "../../../ipc-contracts/guest-frames";
import type { BrowserViewEntry } from "./browser-view-entry";

const boxSchema = z.object({
  index: z.number().int().nonnegative(),
  width: z.number(),
  height: z.number(),
  left: z.number(),
  right: z.number(),
  top: z.number(),
  bottom: z.number(),
});
type Box = z.infer<typeof boxSchema>;
type Region = BrowserResizedEmbeds["regions"][number];

// Only the parent knows the clipped bounds. A child can be stuck in its
// resize listener long after the parent's new layout has been presented.
const bounds = `(()=>{
 const v=visualViewport;
 const x=v?.offsetLeft??0,y=v?.offsetTop??0,w=v?.width??innerWidth,h=v?.height??innerHeight;
 const unit=n=>Math.max(0,Math.min(1,n));
 const boxes=[];
 for(const f of Array.from(document.querySelectorAll("iframe,frame")).slice(0,32)){
   for(let i=0;i<Math.min(32,frames.length);i++){
     if(frames[i]!==f.contentWindow)continue;
     const b=f.getBoundingClientRect();
     boxes.push({index:i,width:f.clientWidth,height:f.clientHeight,
       left:unit((b.left-x)/w),right:unit((b.right-x)/w),
       top:unit((b.top-y)/h),bottom:unit((b.bottom-y)/h)});
     break;
   }
 }
 return boxes;
})()`;

async function measure(entry: BrowserViewEntry): Promise<Box[]> {
  try {
    const value = await Promise.race([
      entry.webContents.executeJavaScriptInIsolatedWorld(
        PRELOAD_WORLD_ID,
        [{ code: bounds }],
        false,
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 50)),
    ]);
    return boxSchema.array().safeParse(value).data ?? [];
  } catch {
    return [];
  }
}

type Child = { frame: WebFrameMain; box: Box; region: Region };
type Watch = { revision: number; children: Child[]; live: () => boolean };
const watches = new WeakMap<BrowserViewEntry, Watch>();

export function resizeTarget(
  entry: BrowserViewEntry,
  revision: number,
  x: number,
  y: number,
): () => boolean {
  const watch = watches.get(entry);
  const targets = watch?.children.filter(
    ({ region: b }) =>
      x >= b.left && x <= b.right && y >= b.top && y <= b.bottom,
  );
  return () =>
    watch !== undefined &&
    watch.revision === revision &&
    watch.live() &&
    !!targets?.length &&
    targets.every(
      ({ frame, region }) =>
        region.ready && !frame.detached && !frame.isDestroyed(),
    );
}

export function observeEmbedResize(
  entry: BrowserViewEntry,
  revision: number,
  report: ((notice: BrowserResizedEmbeds) => void) | undefined,
): (() => Promise<void>) | null {
  watches.delete(entry);
  const guest = entry.webContents;
  if (!report || guest.isDestroyed()) return null;
  const root = guest.mainFrame;
  if (
    !root ||
    root.detached ||
    !root.frames.some((frame) => frame.processId !== root.processId)
  )
    return null;
  const childRevision = entry.pictureChildRevision;
  const children: Child[] = [];
  const watch: Watch = {
    revision,
    children,
    live: () =>
      watches.get(entry) === watch &&
      !guest.isDestroyed() &&
      guest.mainFrame === root &&
      !root.detached &&
      entry.pictureChildRevision === childRevision,
  };
  watches.set(entry, watch);
  const before = measure(entry);
  return async () => {
    const [old, boxes] = await Promise.all([before, measure(entry)]);
    if (!watch.live()) return;
    const frames = root.frames;
    for (const box of boxes) {
      const frame = frames[box.index];
      if (
        !frame ||
        frame.detached ||
        frame.processId === root.processId ||
        box.width <= 0 ||
        box.height <= 0
      )
        continue;
      const prev = old.find((b) => b.index === box.index);
      if (prev && prev.width === box.width && prev.height === box.height)
        continue;
      const { left, top, right, bottom } = box;
      const region = {
        left: Math.min(left, prev?.left ?? left),
        right: Math.max(right, prev?.right ?? right),
        top: Math.min(top, prev?.top ?? top),
        bottom: Math.max(bottom, prev?.bottom ?? bottom),
        ready: false,
      };
      if (region.right > region.left && region.bottom > region.top)
        children.push({ frame, box, region });
    }
    if (!children.length) return;
    const notify = () =>
      report({
        kind: "resizedEmbeds",
        hasBinaryPayload: false,
        revision,
        regions: children.map((c) => c.region),
      });
    notify();
    for (const child of children) {
      void waitForPaint(child, watch.live)
        .then((ready) => {
          if (
            !ready ||
            !watch.live() ||
            child.frame.detached ||
            child.frame.isDestroyed()
          )
            return;
          child.region = { ...child.region, ready: true };
          notify();
        })
        .catch(() => {});
    }
  };
}

// The main process owns the loop. A retired child can finish its last
// frame read but cannot request another one or publish a ready notice.
async function waitForPaint(
  child: Child,
  live: () => boolean,
): Promise<boolean> {
  const { frame, box } = child;
  const limit = performance.now() + 4000;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), 4000);
  });
  try {
    while (
      live() &&
      performance.now() < limit &&
      !frame.detached &&
      !frame.isDestroyed()
    ) {
      const ready: unknown = await Promise.race([
        expired,
        frame.executeJavaScript(
          `new Promise(resolve=>{
 const fits=()=>Math.abs(innerWidth-${box.width})<=1;
 requestAnimationFrame(()=>{
   if(!fits()){resolve(false);return;}
   requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(fits()))));
 });
 })`,
          false,
        ),
      ]);
      if (!live() || performance.now() >= limit) return false;
      if (ready === true) {
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
        return true;
      }
    }
    return false;
  } finally {
    clearTimeout(timer);
  }
}

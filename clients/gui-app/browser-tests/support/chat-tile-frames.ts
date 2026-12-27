import {
  expect,
  type Page,
  type TestInfo,
  type JSHandle,
} from "@playwright/test";
import { installFrameReader } from "./painted-frames";
export type Delivery = "burst" | "frame";
declare global {
  interface Window {
    readonly __resetTile: {
      start(): void;
      startRunning(): void;
      workerPiece(append: boolean): void;
      indexPiece(): void;
      endSilent(): void;
      hideSilent(): void;
      startSplit(): void;
      acceptSteer(): void;
      publishRunning(revision: 1 | 2 | 3 | 4): void;
      finish(delivery: Delivery): Promise<void>;
      retains(rowId: string): boolean;
      reset(): void;
      reconnect(): void;
      show(value: boolean): void;
      remount(): void;
      mount(instanceId: string | null): void;
      accept(): void;
      beginReply(): void;
      providerKey(): void;
      split(): void;
      delta(index: number): void;
      settle(): void;
      state(): {
        epoch: number;
        through: number;
        count: number;
        snapshotCount: number;
        pages: number[][];
        peak: number;
        held: number;
        rangesHeld: number;
        sentId: string | null;
        log: string[];
        trace: string[][];
        index: (number | boolean)[];
      };
    };
  }
}
interface Drawn {
  id: string;
  text: string;
  y: number;
}
interface Frame {
  listHeight: number;
  mounted: number;
  top: number;
  height: number;
  banner: number;
  width: number;
  index: (number | boolean)[];
  frame: number;
  ms: number;
  epoch: number;
  through: number;
  end: number;
  ph: number;
  ordinals: number[];
  sentId: string | null;
  visible: Drawn[];
}
export async function record(page: Page) {
  await installFrameReader(page);
  return page.evaluateHandle(() => {
    const frames: Frame[] = [];
    function rowText(el: HTMLElement) {
      const text = el.innerText;
      // A partial day's first row can start with a date and a paragraph break.
      const heading = el.querySelector<HTMLElement>(
        ":scope > [data-courier-day-heading]:first-child",
      );
      if (!heading) return text;
      const prefix = heading.innerText + "\n";
      return text.startsWith(prefix)
        ? text.slice(prefix.length).replace(/^\n/, "")
        : text;
    }
    function readRows(n: HTMLElement | null, box: DOMRect | undefined) {
      const visible: Drawn[] = [];
      const ordinals: number[] = [];
      let ph = 0;
      if (n && box)
        for (const el of n.querySelectorAll<HTMLElement>(
          '[data-row-key],[data-testid="chat-transcript-placeholder-row"]',
        )) {
          const rect = el.getBoundingClientRect();
          if (
            rect.bottom <= box.top ||
            rect.top >= box.bottom ||
            rect.height === 0 ||
            !el.checkVisibility({
              opacityProperty: true,
              visibilityProperty: true,
            })
          )
            continue;
          const id = el.dataset.rowKey;
          if (!id) {
            ph++;
            ordinals.push(Number(el.dataset.ordinal));
          } else visible.push({ id, text: rowText(el), y: rect.top - box.top });
        }
      return { visible, ph, ordinals };
    }
    const stop = window.__inEveryFrame((frame) => {
      const n = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      const box = n?.getBoundingClientRect();
      const { visible, ph, ordinals } = readRows(n, box);
      const { epoch, through, sentId, index } = window.__resetTile.state();
      if (frames.at(-1)?.frame === frame) frames.pop();
      const banner = document.querySelector<HTMLElement>(
        '[data-testid="chat-composer-reconnecting"]',
      );
      const notice = banner
        ? banner.getBoundingClientRect().height +
          parseFloat(getComputedStyle(banner).marginBottom)
        : 0;
      frames.push({
        listHeight: n?.scrollHeight ?? 0,
        mounted: n?.querySelectorAll("[data-row-key]").length ?? 0,
        top: box?.top ?? 0,
        height: box?.height ?? 0,
        width: innerWidth,
        banner: notice,
        index,
        frame,
        ms: performance.now(),
        epoch,
        through,
        sentId,
        end: n ? n.scrollHeight - n.clientHeight - n.scrollTop : -1,
        ph,
        visible,
        ordinals,
      });
    });
    return {
      first: () => frames[0],
      finish() {
        stop();
        return frames;
      },
    };
  });
}

export type Recording = JSHandle<{ first(): Frame; finish(): Frame[] }>;

export async function stop(track: Recording, info: TestInfo, name: string) {
  const frames = await track.evaluate((recording) => recording.finish());
  await track.dispose();
  await info.attach(name, {
    body: JSON.stringify(frames),
    contentType: "application/json",
  });
  expect(frames.length).toBeGreaterThan(2);
  return frames;
}
export function summarize(frames: Frame[]) {
  const first = frames[0];
  const anchor = first.visible
    .toSorted((a, b) => a.y - b.y)
    .find((r) => r.y >= 0);
  if (!anchor) throw new Error("No visible row on the control frame");
  const ys = frames.map((f) => f.visible.find((r) => r.id === anchor.id)?.y);
  const original = first.visible.filter((r) => r.y >= 0);
  const missing = frames.filter((f) =>
    original.some((row) => !f.visible.some((r) => r.id === row.id)),
  ).length;
  const changed = frames.filter((f) =>
    original.some((row) =>
      f.visible.some((r) => r.id === row.id && r.text !== row.text),
    ),
  ).length;
  return {
    frames: frames.length,
    initialEnd: first.end,
    anchor: anchor.id,
    placeholders: frames.filter((f) => f.ph > 0).length,
    maxPh: Math.max(...frames.map((f) => f.ph)),
    blank: frames.filter((f) => !f.visible.some((r) => r.text.trim())).length,
    doubled: frames.filter(
      (f) => new Set(f.visible.map((r) => r.id)).size !== f.visible.length,
    ).length,
    missing,
    changed,
    drift: Math.max(...ys.map((y) => Math.abs((y ?? anchor.y) - anchor.y))),
  };
}
export function checkStationary(
  frames: Frame[],
  label: string,
  followingReconnect: boolean,
) {
  const result = summarize(frames);

  expect.soft(result, label).toMatchObject({
    placeholders: 0,
    blank: 0,
    doubled: 0,
    missing: 0,
    changed: 0,
  });
  // When following the end, the composer takes room for the reconnect
  // notice. Only discount the measured height while its inset changes.
  // The scroll padding tracks that change one paint later.
  const original = frames[0].visible.filter((r) => r.y >= 0);
  const drift = frames.map((f, i) => {
    const offsets = original.map((row) => {
      const current = f.visible.find((r) => r.id === row.id);
      return current ? current.y - row.y : Number.POSITIVE_INFINITY;
    });
    const movement = (inset: number) =>
      Math.max(...offsets.map((offset) => Math.abs(offset + inset)));
    if (!followingReconnect) return movement(0);
    const previous = frames[i - 1]?.banner ?? 0;
    return Math.min(movement(previous), movement(f.banner));
  });
  expect.soft(Math.max(...drift), label).toBeLessThanOrEqual(1);
}

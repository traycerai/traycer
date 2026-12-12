// Temporary phone diagnostic: this file belongs only on the scroll-probe ref.
const CAPACITY = 2048;
const STRIDE = 40;
const data = new Float64Array(CAPACITY * STRIDE);
const FRAME_CAPACITY = 4096;
const frames = new Float64Array(FRAME_CAPACITY * 2);
const shellTops = new Float64Array(65536);
const shellMounted = new Uint8Array(65536);
const mountedArchived = new Set<string>();
let sequence = 0;
let active = -1;
let frameStart = 0;
let frameScheduled = false;
let closeScheduled = false;
let closeSequence = 0;
let closeFrames = 0;
let frameNumber = 0;
let previousTime = 0;
let previousOffset = 0;
let frameSequence = 0;
let previousFrame = 0;
let samplingFrames = false;
let manualFrames = false;
let frameRequest: number | null = null;

const names = [
  "sequence",
  "start",
  "scrollTop",
  "velocityPxPerMs",
  "syncMs",
  "nextFrameMs",
  "virtualizerChanges",
  "shellRenders",
  "archivedMounts",
  "archivedRerenders",
  "archivedUnmounts",
  "measureCalls",
  "measureMs",
  "rowResizeEntries",
  "remeasureCalls",
  "remeasureMs",
  "layoutCalls",
  "layoutMs",
  "resizeEntries",
  "synchronousChanges",
  "floorReads",
  "floorMs",
  "rectCalls",
  "rectMs",
  "styleCalls",
  "styleMs",
  "boxCalls",
  "boxMs",
  "kind",
  "parentSequence",
  "eventToEndMs",
  "frame",
  "listRenders",
  "botsTabRenders",
  "panelRenders",
  "panelBodyRenders",
  "sameTopShells",
  "movedShells",
  "newShells",
  "botsListRenders",
] as const;

function sampleFrame(time: number): void {
  frameRequest = null;
  if (!samplingFrames) return;
  if (previousFrame !== 0) {
    const base = (frameSequence % FRAME_CAPACITY) * 2;
    frames[base] = time;
    frames[base + 1] = time - previousFrame;
    frameSequence += 1;
  }
  previousFrame = time;
  frameRequest = requestAnimationFrame(sampleFrame);
}

function startFrames(manual: boolean): void {
  if (manual) manualFrames = true;
  if (samplingFrames) return;
  samplingFrames = true;
  previousFrame = 0;
  frameRequest = requestAnimationFrame(sampleFrame);
}

function stopFrames(): void {
  samplingFrames = false;
  previousFrame = 0;
  if (frameRequest !== null) cancelAnimationFrame(frameRequest);
  frameRequest = null;
}

function closeFrame(): void {
  if (sequence !== closeSequence) {
    closeScheduled = false;
    return;
  }
  if (closeFrames > 0) {
    closeFrames -= 1;
    requestAnimationFrame(closeFrame);
    return;
  }
  closeScheduled = false;
  active = -1;
  if (!manualFrames) stopFrames();
}

function nextFrame(): void {
  const time = performance.now();
  const end = sequence;
  frameNumber += 1;
  for (
    let current = Math.max(frameStart, end - CAPACITY);
    current < end;
    current += 1
  ) {
    const base = (current % CAPACITY) * STRIDE;
    if (data[base] === current + 1) {
      data[base + 5] = time - data[base + 1];
      data[base + 31] = frameNumber;
    }
  }
  frameStart = end;
  frameScheduled = false;
}

function reserve(now: number): number {
  const current = sequence++;
  const base = (current % CAPACITY) * STRIDE;
  data.fill(0, base, base + STRIDE);
  data[base] = current + 1;
  data[base + 1] = now;
  if (!frameScheduled) {
    frameStart = current;
    frameScheduled = true;
    requestAnimationFrame(nextFrame);
  }
  return base;
}

export function beginScroll(offset: number): number {
  startFrames(false);
  const now = performance.now();
  const base = reserve(now);
  data[base + 2] = offset;
  data[base + 3] =
    previousTime === 0 || now === previousTime
      ? 0
      : (offset - previousOffset) / (now - previousTime);
  previousTime = now;
  previousOffset = offset;
  active = base;
  return base;
}

export function endScroll(base: number): void {
  data[base + 4] = performance.now() - data[base + 1];
}

export function endGesture(): void {
  if (active < 0) return;
  closeSequence = sequence;
  closeFrames = 1;
  if (!closeScheduled) {
    closeScheduled = true;
    requestAnimationFrame(closeFrame);
  }
}

export function beginUpdate(): number {
  if (active < 0) return -1;
  const parent = active;
  const base = reserve(performance.now());
  data[base + 2] = data[parent + 2];
  data[base + 3] = data[parent + 3];
  data[base + 28] = 1;
  data[base + 29] = data[parent];
  active = base;
  return parent;
}

export function endUpdate(parent: number): void {
  if (parent < 0) return;
  const base = active;
  const now = performance.now();
  data[base + 4] = now - data[base + 1];
  data[base + 30] = now - data[parent + 1];
  active = parent;
}

export function count(slot: number, amount: number): void {
  if (active >= 0) data[active + slot] += amount;
}

export function startMeasure(): number {
  return active < 0 ? -1 : performance.now();
}

export function elapsed(slot: number, started: number): void {
  if (active >= 0 && started >= 0)
    data[active + slot] += performance.now() - started;
}

export function virtualizerChange(sync: boolean): void {
  count(6, 1);
  if (sync) count(19, 1);
}

export function archivedRender(id: string): void {
  if (mountedArchived.has(id)) count(9, 1);
}

export function archivedMount(id: string): void {
  mountedArchived.add(id);
  count(8, 1);
}

export function archivedUnmount(id: string): void {
  mountedArchived.delete(id);
  count(10, 1);
}

export function shellRender(index: number, top: number): void {
  count(7, 1);
  if (index >= shellMounted.length) return;
  if (active >= 0) {
    if (shellMounted[index] === 0) count(38, 1);
    else if (shellTops[index] === top) count(36, 1);
    else count(37, 1);
  }
  shellTops[index] = top;
}

export function shellMount(index: number, mounted: boolean): void {
  if (index < shellMounted.length) shellMounted[index] = mounted ? 1 : 0;
}

interface ProbeWindow extends Window {
  __panelScrollProbe?: {
    dump: () => string;
    reset: () => void;
    startFrames: () => void;
    stopFrames: () => void;
  };
}

if (typeof window !== "undefined") {
  // Count all geometry reads during a sampled scroll, including descendants.
  const originalRect: unknown = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  )?.value;
  if (typeof originalRect !== "function")
    throw new Error("getBoundingClientRect missing");
  Element.prototype.getBoundingClientRect = function () {
    if (active < 0) {
      const value: unknown = Reflect.apply(originalRect, this, []);
      if (!(value instanceof DOMRect)) throw new Error("unexpected rectangle");
      return value;
    }
    const start = performance.now();
    try {
      const value: unknown = Reflect.apply(originalRect, this, []);
      if (!(value instanceof DOMRect)) throw new Error("unexpected rectangle");
      return value;
    } finally {
      count(16, 1);
      count(22, 1);
      const duration = performance.now() - start;
      count(17, duration);
      count(23, duration);
    }
  };
  const originalStyle = window.getComputedStyle;
  window.getComputedStyle = function (element, pseudo) {
    if (active < 0) return originalStyle.call(window, element, pseudo);
    const start = performance.now();
    try {
      return originalStyle.call(window, element, pseudo);
    } finally {
      count(16, 1);
      count(24, 1);
      const duration = performance.now() - start;
      count(17, duration);
      count(25, duration);
    }
  };
  for (const [prototype, properties] of [
    [
      Element.prototype,
      ["scrollWidth", "scrollHeight", "clientWidth", "clientHeight"],
    ],
    [HTMLElement.prototype, ["offsetWidth", "offsetHeight"]],
  ] as const) {
    for (const property of properties) {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
      const getter: unknown =
        descriptor === undefined ? undefined : Reflect.get(descriptor, "get");
      if (
        descriptor === undefined ||
        typeof getter !== "function" ||
        !descriptor.configurable
      )
        continue;
      Object.defineProperty(prototype, property, {
        ...descriptor,
        get(this: Element): number {
          if (active < 0) {
            const value: unknown = Reflect.apply(getter, this, []);
            if (typeof value !== "number")
              throw new Error("unexpected geometry");
            return value;
          }
          const start = performance.now();
          try {
            const value: unknown = Reflect.apply(getter, this, []);
            if (typeof value !== "number")
              throw new Error("unexpected geometry");
            return value;
          } finally {
            count(16, 1);
            count(26, 1);
            const duration = performance.now() - start;
            count(17, duration);
            count(27, duration);
          }
        },
      });
    }
  }
  (window as ProbeWindow).__panelScrollProbe = {
    dump: () => {
      const entries: Array<Record<string, number>> = [];
      for (
        let current = Math.max(0, sequence - CAPACITY);
        current < sequence;
        current += 1
      ) {
        const base = (current % CAPACITY) * STRIDE;
        const entry: Record<string, number> = {};
        names.forEach((name, index) => {
          entry[name] = data[base + index];
        });
        entries.push(entry);
      }
      const frameGaps: Array<{ at: number; gap: number }> = [];
      for (
        let current = Math.max(0, frameSequence - FRAME_CAPACITY);
        current < frameSequence;
        current += 1
      ) {
        const base = (current % FRAME_CAPACITY) * 2;
        frameGaps.push({ at: frames[base], gap: frames[base + 1] });
      }
      return JSON.stringify({
        capacity: CAPACITY,
        dropped: Math.max(0, sequence - CAPACITY),
        units: "milliseconds and CSS pixels",
        attribution:
          "kind 0 is a scroll event; kind 1 is an individual virtualizer notify and parentSequence identifies its surrounding record. syncMs is callback duration, eventToEndMs measures from its parent. Counters remain active through scroll-end and two frames; asynchronous work belongs to the most recent event. sameTopShells counts renders of mounted indexed shells with unchanged top; it does not compare other props. archivedRerenders includes attempted renders of mounted rows. rowResizeEntries counts measured row entries; resizeEntries counts panel width observers. nextFrameMs measures callback arrival, not presentation; frame groups events per callback.",
        entries,
        frameGaps,
        droppedFrames: Math.max(0, frameSequence - FRAME_CAPACITY),
      });
    },
    reset: () => {
      sequence = 0;
      active = -1;
      frameStart = 0;
      previousTime = 0;
      previousOffset = 0;
      data.fill(0);
      frameSequence = 0;
      previousFrame = 0;
      frames.fill(0);
    },
    startFrames: () => startFrames(true),
    stopFrames: () => {
      manualFrames = false;
      stopFrames();
    },
  };
}

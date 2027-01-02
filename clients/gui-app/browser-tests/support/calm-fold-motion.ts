import assert from "node:assert/strict";

export interface FrameSample extends PaintedRow {
  readonly frameTime: number;
  readonly sampledAt: number;
  readonly frame: number;
  readonly end: number;
  readonly liveHeight: number;
  readonly indicator: number | null;
  readonly endInset: string;
  readonly rowKeys: readonly string[];
}

export interface WriterEvent {
  readonly frame: number;
  readonly order: number;
  readonly source: string;
  readonly path: string;
  readonly from: number;
  readonly to: number;
}

interface PaintedRow {
  readonly top: number;
  readonly maxTop: number;
  readonly prefix: number | null;
  readonly upperRowTop: number | null;
  readonly upperHeight: number | null;
  readonly steerTop: number | null;
}

function measured(frame: PaintedRow): frame is PaintedRow & {
  prefix: number;
  upperRowTop: number;
  upperHeight: number;
  steerTop: number;
} {
  return (
    frame.prefix !== null &&
    frame.upperRowTop !== null &&
    frame.upperHeight !== null &&
    frame.steerTop !== null
  );
}

function glideError(
  start: PaintedRow,
  after: PaintedRow & { prefix: number },
  glide: number,
) {
  if (!glide) return null;
  if (start.prefix === null) return "missing glide origin";
  // The first 33.4 ms are the steepest possible frame of the 200 ms
  // cubic ease-out, even after a stall. Measure the whole tool overflow
  // from the held viewport in row coordinates, excluding prefix changes.
  const overflow = after.maxTop - start.top - (after.prefix - start.prefix);
  const remaining = overflow * (1 - 33.4 / 200) ** 3;
  // The glide snaps to the end when at most 1.5 px would remain.
  const limit = Math.round(remaining <= 1.5 ? overflow : overflow - remaining);
  return glide > limit ? "oversized glide" : null;
}

export function unexplainedStep(
  before: PaintedRow,
  after: PaintedRow,
  writes: readonly WriterEvent[],
  start: PaintedRow,
): string | null {
  if (!measured(before) || !measured(after)) return "missing row measurement";
  const prefix = after.prefix - before.prefix;
  let compensation = 0;
  let glide = 0;
  for (const w of writes) {
    if (/\b(?:issue|scrollToEnd)\b/.test(w.path)) return "end reissue";
    const delta = w.to - w.from;
    if (!delta) continue;
    if (w.source === "list") {
      if (compensation || delta !== Math.round(prefix)) return "list remainder";
      compensation = delta;
    } else {
      if (glide || delta < 0 || !/\bglide\b/.test(w.path))
        return "non-glide writer";
      glide = delta;
    }
  }
  const error = glideError(start, after, glide);
  if (error) return error;
  // A shorter natural end (including a closing reserve) can clamp the
  // offset. Only the part of the range change that reaches the view counts.
  const scroll = Math.min(before.top + compensation + glide, after.maxTop);
  const command = prefix - (scroll - before.top);
  const steer = command + after.upperHeight - before.upperHeight;
  if (Math.abs(after.upperRowTop - before.upperRowTop - command) > 1)
    return "command drift";
  if (Math.abs(after.steerTop - before.steerTop - steer) > 1)
    return "message drift";
  return null;
}

export function settledEnd(frame: Pick<FrameSample, "top" | "maxTop">) {
  return Math.abs(frame.maxTop - frame.top) <= 1;
}

// On a cold WebKit page the base can paint the open command one frame
// before ordinary follow pays the working indicator. The list can also
// round the open end by one pixel on both builds. A carried split must
// arrive paid. The first shrinking frame always uses the full motion check.
export function checkArrival(
  engine: string,
  seen: readonly FrameSample[],
  arrival: readonly WriterEvent[],
  {
    firstSteer: first,
    runningWrites,
  }: { firstSteer: number; runningWrites: number },
) {
  const [open, paid] = seen;
  const changes = arrival.filter((w) => w.frame > first && w.from !== w.to);
  if (settledEnd(open) && !changes.length) return seen;
  assert.equal(changes.length, 1);
  const [write] = changes;
  assert.ok(write.order < runningWrites);
  assert.equal(write.frame, first + 1);
  assert.equal(write.from, open.top);
  assert.equal(write.to, paid.top);
  assert.equal(paid.liveHeight, open.liveHeight);
  if (!measured(open) || !measured(paid)) throw new Error("missing open split");
  if (settledEnd(open)) {
    assert.equal(write.source, "list");
    assert.match(write.path, /\bscrollToEnd\b/);
    const shift = open.top - paid.top;
    assert.equal(Math.abs(shift), 1);
    assert.equal(open.maxTop, Math.max(open.top, paid.top));
    if (paid.top !== paid.maxTop) {
      // On main, WebKit reissues the one-line dock's end one pixel
      // short while the indicator is present. The range does not move.
      assert.equal(engine, "webkit");
      assert.equal(arrival.filter((w) => w.frame === write.frame).length, 1);
      assert.equal(open.top, open.maxTop);
      assert.equal(paid.top, paid.maxTop - 1);
      assert.equal(paid.prefix, open.prefix);
      assert.deepEqual(paid.rowKeys, open.rowKeys);
      assert.equal(paid.maxTop, open.maxTop);
      assert.equal(paid.top, open.top - 1);
      for (const frame of [open, paid]) {
        assert.equal(frame.endInset, "130px");
        assert.equal(frame.indicator, 36);
      }
    }
    assert.equal(paid.upperRowTop, open.upperRowTop + shift);
    assert.equal(paid.steerTop, open.steerTop + shift);
    return seen;
  }
  assert.equal(paid.top, paid.maxTop);
  assert.equal(write.source, "app");
  assert.match(write.path, /\bissue\b/);
  assert.equal(write.to, open.maxTop);
  assert.ok(Math.abs(open.end - (paid.indicator ?? 0)) <= 1);
  assert.equal(paid.upperRowTop, open.upperRowTop - open.end);
  assert.equal(paid.steerTop, open.steerTop - open.end);
  return seen.slice(1);
}

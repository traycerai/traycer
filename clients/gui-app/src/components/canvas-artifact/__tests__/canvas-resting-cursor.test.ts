import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import {
  BOARD,
  FakePeer,
  layout,
  NOTE,
  NOTE_AND_BOARD,
  openOn,
  type SentFrame,
} from "./canvas-peer-test-support";

const ADA = { name: "Ada", color: "#2244aa" };
/** Others stop showing a cursor that has not been renewed for this long. */
const EXPIRY_MS = 30_000;

let peer: FakePeer;
let store: RecordsCanvasLayoutStore;

beforeEach(() => {
  vi.useFakeTimers();
  peer = new FakePeer(1, "pool");
  store = openOn(peer, NOTE_AND_BOARD);
});

afterEach(() => {
  store.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Passes the time and returns what was sent meanwhile. */
function sentWithin(ms: number): SentFrame[] {
  const { sent } = peer.last;
  const before = sent.length;
  vi.advanceTimersByTime(ms);
  return sent.slice(before);
}

function rest(): void {
  store.presence.publishCursor("page", 10, 20, ADA);
}

describe("a pointer that rests on the canvas", () => {
  it("is shown again before it expires, for as long as it rests", () => {
    rest();
    for (let halfMinute = 0; halfMinute < 4; halfMinute += 1) {
      const sent = sentWithin(EXPIRY_MS);
      expect(sent.length).toBeGreaterThan(0);
      for (const frame of sent)
        expect(frame).toMatchObject({
          kind: "presence.cursor",
          page: "page",
          x: 10,
          y: 20,
          user: ADA,
        });
    }
    const numbers = peer.last.sent.map(({ seq }) => seq);
    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
  });

  it("is shown where it moved last", () => {
    rest();
    store.presence.publishCursor("page", 30, 40, ADA);
    expect(sentWithin(EXPIRY_MS).at(-1)).toMatchObject({ x: 30, y: 40 });
  });

  it.each([
    ["the pointer leaves", () => store.presence.clearCursor()],
    ["no view shows the canvas any more", () => store.leave()],
    ["the canvas closes", () => store.dispose()],
  ])("is taken back once when %s, and never shown again", (_, end) => {
    rest();
    end();
    expect(peer.last.sent.at(-1)?.kind).toBe("presence.cursor.clear");
    expect(vi.getTimerCount()).toBe(0);
    expect(sentWithin(120_000)).toEqual([]);
  });

  it("is not renewed while the window is hidden, and again once it shows", () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("visible");
    rest();
    visibility.mockReturnValue("hidden");
    expect(sentWithin(120_000)).toEqual([]);
    peer.last.recordsUnavailable();
    peer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(peer.last.sent).toHaveLength(1);
    visibility.mockReturnValue("visible");
    expect(sentWithin(EXPIRY_MS).at(0)).toMatchObject({
      kind: "presence.cursor",
      x: 10,
    });
  });

  it("is shown after a reconnect without moving", () => {
    rest();
    peer.last.recordsUnavailable();
    expect(sentWithin(120_000)).toEqual([]);
    peer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(peer.last.sent.at(-1)).toMatchObject({
      kind: "presence.cursor",
      seq: 2,
      x: 10,
    });
  });

  it("is not sent while the connection is away, and at once when it is back", () => {
    rest();
    peer.last.status("reconnecting", null, null, "held");
    expect(sentWithin(120_000)).toEqual([]);
    peer.last.status("open", null, null, "continued");
    expect(peer.last.sent.at(-1)).toMatchObject({
      kind: "presence.cursor",
      seq: 2,
    });
  });

  it("goes with the person to the next server", () => {
    rest();
    peer = new FakePeer(1, "computer");
    store.setPeer(peer);
    peer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(peer.last.sent).toMatchObject([{ kind: "presence.cursor", x: 10 }]);
  });

  it("is forgotten when it leaves while the connection is away", () => {
    rest();
    peer.last.recordsUnavailable();
    store.presence.clearCursor();
    peer.last.snapshot(layout(NOTE, BOARD), 10, 0);
    expect(peer.last.sent).toHaveLength(1);
    expect(sentWithin(120_000)).toEqual([]);
  });
});

import {
  ACTIONS,
  HOST_LINES,
  PAGE,
  dropConnection,
  freshNode,
  grantNewestClaim,
  hookState,
  mountConnecting,
  mouseClick,
  openOn,
  paintPage,
  reachedHost,
  reportPage,
  settleFrames,
  tile,
  type Action,
  type HostLine,
  type MountedTile,
} from "./browser-peek-tile-connecting-fixture";
import { UNAIMED_WHEEL } from "@/lib/browser-view/sessions/screencast-input-encoding";
import { act, cleanup } from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { FakeStreamClient } from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { describe, expect, it, vi } from "vitest";
import { recordHandoffToken } from "@/lib/browser-view/sessions/screencast-handoff-tokens";

/**
 * Input made while the tile's stream is still connecting. What reaches the
 * host must not depend on when the stream opened: each row expects the frames
 * the SAME action sends when it is made once the stream is open and the page
 * has been reported, recorded through the same tile.
 */

/** `action` made once the stream is open and the page reported. */
function actAfterOpen(action: Action, line: HostLine): void {
  mountConnecting();
  openOn(line, false);
  action.begin();
  grantNewestClaim();
  action.finish();
  settleFrames();
}

const sentOnceOpenCache = new Map<
  Action,
  Map<HostLine, Array<Record<string, unknown>>>
>();

/** What `actAfterOpen` sends, recorded once for the rows that expect it. */
function sentOnceOpen(
  action: Action,
  line: HostLine,
): Array<Record<string, unknown>> {
  const byLine =
    sentOnceOpenCache.get(action) ??
    new Map<HostLine, Array<Record<string, unknown>>>();
  sentOnceOpenCache.set(action, byLine);
  const known = byLine.get(line);
  if (known !== undefined) return known;
  actAfterOpen(action, line);
  const sent = reachedHost();
  byLine.set(line, sent);
  return sent;
}

/** `action` made while connecting; `connect` is how the stream then gets there. */
function actBeforeOpen(
  action: Action,
  line: HostLine,
  connect: (mounted: MountedTile) => void,
): void {
  const mounted = mountConnecting();
  action.begin();
  connect(mounted);
  openOn(line, false);
  grantNewestClaim();
  action.finish();
  settleFrames();
}

const CONNECTS: Readonly<Record<string, (mounted: MountedTile) => void>> = {
  "just before the stream opens": () => {},
  "on a slow connect": () => {
    act(() => {
      vi.advanceTimersByTime(1_500);
    });
  },
  "before a failed redial": () => {
    dropConnection();
    dropConnection();
  },
  "before a late handoff token replaces the subscription": ({ node }) => {
    act(() => {
      recordHandoffToken(node, "handoff-token");
    });
  },
};

describe.each(HOST_LINES)(
  "input made while connecting to %s",
  (_host, line) => {
    describe.each(Object.entries(CONNECTS))("%s", (_when, connect) => {
      it.each(Object.entries(ACTIONS))(
        "sends %s as it would once open",
        (_name, action) => {
          const onceOpen = sentOnceOpen(action, line);
          if (action === ACTIONS["a tap"]) {
            // Both streams are blank. Only the newer host takes the
            // zero-distance control claim. Neither gets a page press.
            expect(onceOpen).toEqual([
              { kind: "arm", hasBinaryPayload: false },
              ...(line.minor >= 2
                ? [{ ...UNAIMED_WHEEL, hasBinaryPayload: false }]
                : []),
            ]);
          } else expect(onceOpen.length).toBeGreaterThan(0);

          actBeforeOpen(action, line, connect);

          expect(reachedHost()).toEqual(onceOpen);
        },
      );
    });

    it.each(Object.entries(ACTIONS))(
      "sends %s made before the tile had a connection that lasts as it would once open",
      (_name, action) => {
        const onceOpen = sentOnceOpen(action, line);

        cleanup();
        hookState.streamClient = null;
        const node = freshNode();
        const view = renderPeekTile(tile(node, true));
        action.begin();
        for (const client of [
          new FakeStreamClient(false),
          null,
          new FakeStreamClient(false),
        ]) {
          hookState.streamClient = client;
          view.rerender(tile(node, true));
        }
        openOn(line, false);
        grantNewestClaim();
        action.finish();
        settleFrames();

        expect(reachedHost()).toEqual(onceOpen);
      },
    );

    it.each(Object.entries(ACTIONS))(
      "sends %s made while an opened stream is redialing as it would once open",
      (_name, action) => {
        const onceOpen = sentOnceOpen(action, line);

        mountConnecting();
        openOn(line, false);
        // Lost while the tab was still on its way to the page it is on later.
        reportPage(`${PAGE}/before`, true);
        dropConnection();
        action.begin();
        dropConnection();
        openOn(line, false);
        grantNewestClaim();
        action.finish();
        settleFrames();

        expect(reachedHost()).toEqual(onceOpen);
      },
    );

    it("keeps a click through a slow grant, both before and after open", () => {
      const grantLate = (): Array<Record<string, unknown>> => {
        act(() => {
          vi.advanceTimersByTime(1_500);
        });
        grantNewestClaim();
        settleFrames();
        return reachedHost();
      };
      mountConnecting();
      openOn(line, false);
      mouseClick();
      const onceOpen = grantLate();
      expect(
        onceOpen.map((frame) =>
          frame.kind === "pointer" ? frame.type : frame.kind,
        ),
      ).toEqual(line.minor >= 2 ? ["arm", "down", "up"] : ["arm"]);

      mountConnecting();
      mouseClick();
      openOn(line, false);

      expect(grantLate()).toEqual(onceOpen);
    });

    it.each(["a click", "a tap", "a swipe", "a wheel"])(
      "lands a second press made after %s",
      (first) => {
        const pressAfterPaint = (): Array<Record<string, unknown>> => {
          const before = reachedHost().length;
          paintPage(7);
          expect(reachedHost()).toHaveLength(before);
          mouseClick();
          grantNewestClaim();
          settleFrames();
          return reachedHost().slice(before);
        };
        actAfterOpen(ACTIONS[first], line);
        const onceOpen = pressAfterPaint();
        expect(onceOpen).toMatchObject([
          { type: "down", castSequence: 7 },
          { type: "up", castSequence: 7 },
        ]);

        actBeforeOpen(ACTIONS[first], line, () => {});

        expect(pressAfterPaint()).toEqual(onceOpen);
      },
    );
  },
);

import {
  ACTIONS,
  HOST_LINES,
  PAGE,
  POINT,
  V154_SCREENCAST_LINE,
  dropConnection,
  focusKeyInput,
  freshNode,
  grantNewestClaim,
  imeInput,
  inputReachedHost,
  liveStream,
  mountConnecting,
  openOn,
  overlay,
  paintPage,
  reachedHost,
  reportPage,
  settleFrames,
  tile,
  type Action,
  type HostLine,
} from "./browser-peek-tile-connecting-fixture";
import { act, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { dropLibraryStylesheets } from "@/__tests__/drop-library-stylesheets";
import { recordHandoffToken } from "@/lib/browser-view/sessions/screencast-handoff-tokens";
import { UNAIMED_WHEEL } from "@/lib/browser-view/sessions/screencast-input-encoding";
import {
  CURRENT_SCREENCAST_LINE,
  emitDialogOpened,
} from "./browser-peek-tile-stream-fixture";

beforeEach(dropLibraryStylesheets);

/**
 * The page is still loading when the stream opens, so the host's first report
 * says so.
 */
describe.each(HOST_LINES)(
  "input made while connecting to %s, whose page is loading",
  (_host, line) => {
    it.each(Object.entries(ACTIONS))(
      "sends %s as it would once open",
      (_name, action) => {
        mountConnecting();
        openOn(line, true);
        action.begin();
        grantNewestClaim();
        action.finish();
        settleFrames();
        const onceOpen = reachedHost();
        expect(onceOpen.length).toBeGreaterThan(0);

        mountConnecting();
        action.begin();
        openOn(line, true);
        grantNewestClaim();
        action.finish();
        settleFrames();

        expect(reachedHost()).toEqual(onceOpen);
      },
    );
  },
);

/** The tab goes to another page: what the host reports while it does. */
function goToNextPage(): void {
  reportPage(PAGE, true);
  reportPage(`${PAGE}/next`, true);
  reportPage(`${PAGE}/next`, false);
}

function openDialog(): void {
  emitDialogOpened(liveStream(), 1);
}

/** `action` on a painted page, with `beforeGrant` between it and the grant. */
function actOnPaintedPage(
  action: Action,
  line: HostLine,
  beforeGrant: () => void,
): void {
  mountConnecting();
  openOn(line, false);
  paintPage(7);
  action.begin();
  beforeGrant();
  grantNewestClaim();
  action.finish();
  settleFrames();
}

const AIMED_ACTIONS = [
  "a click",
  "a press still held at the grant",
  "a tap",
  "a swipe",
  "a wheel",
] as const;

const TYPED_ACTIONS = [
  "an Enter",
  "typed text",
  "a paste",
  "a composition",
  "a composition still under way at the grant",
] as const;

/**
 * Made just after the stream opened, and the page navigates before the grant.
 * The video picture's rows are in `screencast-unarmed-input.test.tsx`.
 */
describe("input made before its grant, with a navigation between", () => {
  it.each(AIMED_ACTIONS)(
    "sends %s to a current host as it would with no navigation",
    (name) => {
      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, () => {});
      const without = reachedHost();
      expect(without).toContainEqual(
        expect.objectContaining({ castSequence: 7 }),
      );

      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, goToNextPage);

      expect(reachedHost()).toEqual(without);
    },
  );

  it.each(TYPED_ACTIONS)(
    "sends one unaimed wheel for %s to a current host, and then the next typing",
    (name) => {
      const typeNext = (): Array<Record<string, unknown>> => {
        const before = reachedHost().length;
        ACTIONS["typed text"].begin();
        return reachedHost().slice(before);
      };
      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, () => {});
      const nextWithout = typeNext();
      expect(nextWithout.length).toBeGreaterThan(0);

      actOnPaintedPage(ACTIONS[name], CURRENT_SCREENCAST_LINE, goToNextPage);

      expect(inputReachedHost()).toEqual([
        { ...UNAIMED_WHEEL, hasBinaryPayload: false },
      ]);
      expect(typeNext()).toEqual(nextWithout);
    },
  );

  it.each([
    [
      "each of them on its own frame across a navigation",
      goToNextPage,
      [
        [7, 40],
        [8, 20],
      ],
    ],
    [
      "separate deltas on the current frame when the page stays",
      () => {},
      [
        [8, 40],
        [8, 20],
      ],
    ],
  ] as const)(
    "sends two wheels made on two frames as %s",
    (_name, beforeGrant, scrolls) => {
      mountConnecting();
      openOn(CURRENT_SCREENCAST_LINE, false);
      paintPage(7);
      fireEvent.wheel(overlay(), { ...POINT, deltaY: 40 });
      paintPage(8);
      fireEvent.wheel(overlay(), { ...POINT, deltaY: 20 });
      beforeGrant();
      grantNewestClaim();
      settleFrames();

      expect(
        inputReachedHost().map(({ castSequence, deltaY }) => [
          castSequence,
          deltaY,
        ]),
      ).toEqual(scrolls);
    },
  );

  it.each([
    ["and then the page navigates", [openDialog, goToNextPage]],
    ["after the page navigates", [goToNextPage, openDialog]],
  ] as const)(
    "sends nothing of a composition a page dialog cancels, %s",
    (_name, events) => {
      mountConnecting();
      openOn(CURRENT_SCREENCAST_LINE, false);
      paintPage(7);
      focusKeyInput();
      grantNewestClaim();
      fireEvent.compositionStart(imeInput());
      for (const happen of events) happen();

      fireEvent.compositionEnd(imeInput(), { data: "composed" });
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each([...AIMED_ACTIONS, ...TYPED_ACTIONS])(
    "sends a host serving @2.1 nothing of %s but a tap",
    (name) => {
      actOnPaintedPage(ACTIONS[name], V154_SCREENCAST_LINE, () => {});
      const without = inputReachedHost();
      expect(without.length).toBeGreaterThan(0);

      actOnPaintedPage(ACTIONS[name], V154_SCREENCAST_LINE, goToNextPage);

      expect(inputReachedHost()).toEqual(name === "a tap" ? without : []);
    },
  );
});

describe("input made before its claim could reach the host is not kept", () => {
  it.each(Object.entries(ACTIONS))(
    "drops %s when the tile shows another tab",
    (_name, action) => {
      const { view } = mountConnecting();
      action.begin();

      view.rerender(tile({ ...freshNode(), tabId: "another-tab" }, true));
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each(Object.entries(ACTIONS))(
    "drops %s when the tile is hidden",
    (_name, action) => {
      const { view, node } = mountConnecting();
      action.begin();

      view.rerender(tile(node, false));
      view.rerender(tile(node, true));
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each(Object.entries(ACTIONS))(
    "drops %s when the stream closes for good, though another is opened later",
    (_name, action) => {
      const { node } = mountConnecting();
      action.begin();

      act(() => {
        liveStream().emitFatal("not allowed");
      });
      act(() => {
        recordHandoffToken(node, "handoff-token");
      });
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );

  it.each(Object.entries(ACTIONS))(
    "drops %s still waiting for its grant when an open stream is lost",
    (_name, action) => {
      mountConnecting();
      openOn(CURRENT_SCREENCAST_LINE, false);
      action.begin();

      dropConnection();
      openOn(CURRENT_SCREENCAST_LINE, false);
      grantNewestClaim();
      settleFrames();

      expect(inputReachedHost()).toEqual([]);
    },
  );
});

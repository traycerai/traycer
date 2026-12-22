import { act, fireEvent, screen } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { FakeStreamSession } from "./browser-peek-tile-stream-fixture";

/** A painted, uncovered page that can take the next press. */
export function presentLiveFrame(stream: FakeStreamSession): void {
  act(() => {
    stream.emit(
      {
        kind: "started",
        hasBinaryPayload: false,
        frameWidth: 800,
        frameHeight: 600,
        deviceScaleFactor: 1,
      },
      null,
    );
    stream.emit(
      {
        kind: "frame",
        hasBinaryPayload: true,
        sequence: 7,
        metadata: {
          offsetTop: 0,
          pageScaleFactor: 1,
          deviceWidth: 800,
          deviceHeight: 600,
          scrollOffsetX: 0,
          scrollOffsetY: 0,
          timestamp: 1,
        },
      },
      new Uint8Array([1, 2, 3]),
    );
  });
  const image = screen.getByAltText<HTMLImageElement>("Browser screencast");
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 800, 600),
  );
  fireEvent.load(image);
  expect(screen.queryByTestId("screencast-connecting")).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Browser screencast controls" })
      .getAttribute("aria-disabled"),
  ).toBeNull();
}

import { createEvent, fireEvent } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  FRAME_METADATA,
  fireTap,
  mountController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

it("keeps IME focus after a touch tap and its compatibility mousedown", () => {
  const { controller, imeInput, overlay } = mountController(undefined);
  controller.setVisible(true);
  const run = controller.noteFrameArrived(7, FRAME_METADATA);
  controller.notePresentedFrame({ sequence: 7, run });
  expect(document.activeElement).toBe(document.body);

  const point = { clientX: 200, clientY: 300 };
  fireTap(overlay, point);
  expect(document.activeElement).toBe(imeInput);

  const mousedown = createEvent.mouseDown(overlay, { ...point, button: 0 });
  fireEvent(overlay, mousedown);

  expect(mousedown.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(imeInput);
});

it("cancels native touch when pointer capture is lost", () => {
  const { controller, overlay, sent } = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => true,
  });
  controller.setVisible(true);
  const run = controller.noteFrameArrived(7, FRAME_METADATA);
  controller.notePresentedFrame({ sequence: 7, run });

  fireEvent.pointerDown(overlay, {
    pointerId: 9,
    pointerType: "touch",
    isPrimary: true,
    clientX: 200,
    clientY: 300,
    button: 0,
    buttons: 1,
  });
  fireEvent.lostPointerCapture(overlay, { pointerId: 9, pointerType: "touch" });
  controller.noteArmed(1);

  expect(
    sent.filter((frame) => frame.kind === "pointer").map(({ type }) => type),
  ).toEqual(["touchStart", "touchCancel"]);
});

it("cancels a native touch from its last frame when the release surface cannot be mapped", () => {
  const { controller, image, overlay, sent } = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => true,
  });
  controller.setVisible(true);
  const run = controller.noteFrameArrived(7, FRAME_METADATA);
  controller.notePresentedFrame({ sequence: 7, run });
  fireEvent.pointerDown(overlay, {
    pointerId: 10,
    pointerType: "touch",
    isPrimary: true,
    clientX: 200,
    clientY: 300,
    button: 0,
    buttons: 1,
  });

  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect());
  fireEvent.pointerUp(overlay, {
    pointerId: 10,
    pointerType: "touch",
    clientX: 200,
    clientY: 300,
    button: 0,
    buttons: 0,
  });
  controller.noteArmed(1);

  expect(
    sent.filter((frame) => frame.kind === "pointer").map(({ type }) => type),
  ).toEqual(["touchStart", "touchCancel"]);
});

it("retires a queued native touch gesture when the page navigates before control arrives", () => {
  const { controller, overlay, sent } = mountController({
    readHostIsMac: () => null,
    readNativeTouch: () => true,
  });
  controller.setVisible(true);
  const run = controller.noteFrameArrived(7, FRAME_METADATA);
  controller.notePresentedFrame({ sequence: 7, run });
  // The stream is not open, so the contact queues for the grant.
  controller.noteStreamLost(false);
  controller.noteNavState("https://before.example", false);
  fireEvent.pointerDown(overlay, {
    pointerId: 11,
    pointerType: "touch",
    isPrimary: true,
    clientX: 200,
    clientY: 300,
    button: 0,
    buttons: 1,
  });

  controller.noteNavState("https://after.example", true);
  controller.noteStreamOpened(false);
  controller.noteArmed(1);
  fireEvent.pointerUp(overlay, {
    pointerId: 11,
    pointerType: "touch",
    clientX: 200,
    clientY: 300,
    button: 0,
    buttons: 0,
  });

  expect(sent.filter((frame) => frame.kind === "pointer")).toEqual([]);
});

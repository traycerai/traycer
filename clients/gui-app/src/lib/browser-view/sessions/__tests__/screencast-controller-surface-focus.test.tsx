import { createEvent, fireEvent } from "@testing-library/react";
import { expect, it } from "vitest";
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

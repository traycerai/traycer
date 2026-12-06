import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import {
  armViaGesture,
  fireTap,
  mountController,
  presentedAt,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";

afterEach(() => {
  cleanup();
  setMobileApp(false);
  setMobileAppPlatform(null);
});

describe("mobile screencast keyboard follows the settled remote field", () => {
  it("keeps the current keyboard until the matching settled tap names an editable", async () => {
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, imeSpareInput, sent } = mounted;
    armViaGesture(mounted, 4);
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 4,
      documentRevision: 1,
      settledTapId: null,
      editable: true,
    });
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(7));

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(imeInput);

    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 4,
      documentRevision: 1,
      settledTapId: tap.focusTapId + 1,
      editable: false,
    });
    expect(document.activeElement).toBe(imeInput);

    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 4,
      documentRevision: 1,
      settledTapId: tap.focusTapId,
      editable: true,
    });
    expect(document.activeElement).toBe(imeInput);

    fireEvent.compositionStart(imeInput);
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 4,
      documentRevision: 1,
      settledTapId: null,
      editable: false,
    });
    expect(document.activeElement).toBe(imeInput);
    await act(async () => {
      fireEvent.compositionEnd(imeInput, { data: "done" });
      await Promise.resolve();
    });
    expect(document.activeElement).not.toBe(imeInput);
    expect(document.activeElement).not.toBe(imeSpareInput);
  });

  it("ignores a focus reply from the wrong arm or an older document", () => {
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 5);
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 5,
      documentRevision: 3,
      settledTapId: null,
      editable: true,
    });
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(8));
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");

    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 4,
      documentRevision: 3,
      settledTapId: tap.focusTapId,
      editable: true,
    });
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 5,
      documentRevision: 2,
      settledTapId: tap.focusTapId,
      editable: false,
    });
    expect(document.activeElement).toBe(imeInput);
  });

  it("keeps the installed app on the window body until a tap settles non-editable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, sent } = mounted;
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: null,
      documentRevision: 1,
      settledTapId: null,
      editable: false,
    });
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(9));

    expect(document.activeElement).toBe(document.body);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    expect(document.activeElement).toBe(document.body);
    const arm = sent.findLast((frame) => frame.kind === "arm");
    if (arm?.kind !== "arm") throw new Error("touch did not request control");
    controller.noteArmed(arm.armEpoch);
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(document.body);

    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: arm.armEpoch,
      documentRevision: 1,
      settledTapId: tap.focusTapId,
      editable: false,
    });
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses the installed app input only after the matching tap settles editable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: null,
      documentRevision: 1,
      settledTapId: null,
      editable: false,
    });
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(10));

    expect(document.activeElement).toBe(document.body);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    expect(document.activeElement).toBe(document.body);
    const arm = sent.findLast((frame) => frame.kind === "arm");
    if (arm?.kind !== "arm") throw new Error("touch did not request control");
    controller.noteArmed(arm.armEpoch);
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(document.body);

    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: arm.armEpoch,
      documentRevision: 1,
      settledTapId: tap.focusTapId,
      editable: true,
    });
    expect(document.activeElement).toBe(imeInput);
  });
});

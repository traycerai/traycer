import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import type { BrowserScreencastServerFrame } from "@traycer/protocol/host/browser/contracts";
import {
  armViaGesture,
  fireTap,
  mountController,
  presentedAt,
  type MountedController,
  textFocusFrame,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import { field } from "@/lib/browser-view/sessions/__tests__/screencast-text-field-mirror-support";

afterEach(() => {
  cleanup();
  setMobileApp(false);
  setMobileAppPlatform(null);
  vi.restoreAllMocks();
});

beforeEach(() => {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...matchMedia(query),
    matches: query === "(pointer: coarse)",
  }));
});

function lastTapId(mounted: MountedController): number {
  const release = mounted.sent.findLast(
    (frame) =>
      frame.kind === "pointer" &&
      (frame.type === "up" || frame.type === "touchEnd"),
  );
  if (release?.kind !== "pointer" || release.focusTapId === undefined)
    throw new Error("release did not carry its focus tap id");
  return release.focusTapId;
}

/** A primary finger: a native contact that is not primary is ignored. */
const FINGER = {
  pointerId: 2,
  pointerType: "touch",
  isPrimary: true,
  button: 0,
};

function fingerDownAt(
  overlay: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  fireEvent.pointerDown(overlay, { ...FINGER, clientX, clientY, buttons: 1 });
}

function fingerUpAt(
  overlay: HTMLElement,
  clientX: number,
  clientY: number,
): void {
  fireEvent.pointerUp(overlay, { ...FINGER, clientX, clientY, buttons: 0 });
}

function tapAt(overlay: HTMLElement, clientX: number, clientY: number): void {
  fingerDownAt(overlay, clientX, clientY);
  fingerUpAt(overlay, clientX, clientY);
}

describe("mobile screencast keyboard follows the settled remote field", () => {
  it("closes immediately when the page reports noneditable during composition", async () => {
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 4);
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 4,
        documentRevision: 1,
        settledTapId: null,
        editable: true,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(7));

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(imeInput);

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 4,
        documentRevision: 1,
        settledTapId: tap.focusTapId + 1,
        editable: false,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 4,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    controller.noteViewportEpoch(2);
    expect(document.activeElement).toBe(imeInput);

    fireEvent.compositionStart(imeInput);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 4,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      fireEvent.compositionEnd(imeInput, { data: "done" });
      await Promise.resolve();
    });
    expect(document.activeElement).not.toBe(imeInput);
  });

  it("ignores a focus reply from the wrong arm or an older document", () => {
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    armViaGesture(mounted, 5);
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 5,
        documentRevision: 3,
        settledTapId: null,
        editable: true,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(8));
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 4,
        documentRevision: 3,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 5,
        documentRevision: 2,
        settledTapId: tap.focusTapId,
        editable: false,
      }),
    );
    expect(document.activeElement).toBe(imeInput);
  });

  it("keeps the installed app on the window body until a tap settles non-editable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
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

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: arm.armEpoch,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: false,
      }),
    );
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses the installed app input only after the matching tap settles editable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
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

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: arm.armEpoch,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);
  });

  it("drops a queued tap's focus and recovers the keyboard after geometry unblocks", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(10));

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const arm = sent.findLast((frame) => frame.kind === "arm");
    if (arm?.kind !== "arm") throw new Error("touch did not request control");
    expect(sent.filter((frame) => frame.kind === "pointer")).toEqual([]);

    controller.setVideoGeometryBlocked(true);
    controller.setVideoGeometryBlocked(false);
    controller.noteArmed(arm.armEpoch);
    expect(sent.filter((frame) => frame.kind === "pointer")).toEqual([]);
    expect(document.activeElement).toBe(document.body);

    // The queued first tap was assigned id 1. Its late answer must not revive it.
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: arm.armEpoch,
        documentRevision: 1,
        settledTapId: 1,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(document.body);

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const recoveredTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (
      recoveredTap?.kind !== "pointer" ||
      recoveredTap.focusTapId === undefined
    )
      throw new Error("recovered tap did not carry its focus tap id");
    expect(recoveredTap.focusTapId).toBe(2);

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: arm.armEpoch,
        documentRevision: 1,
        settledTapId: recoveredTap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireEvent.keyDown(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    fireEvent.keyUp(imeInput, { key: "ArrowLeft", code: "ArrowLeft" });
    expect(
      sent
        .filter((frame) => frame.kind === "keyboard")
        .map((frame) => frame.type),
    ).toEqual(["rawKeyDown", "keyUp"]);
  });

  it("does not raise the keyboard for a wrong-arm editable reply", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(12));
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const arm = sent.findLast((frame) => frame.kind === "arm");
    if (arm?.kind !== "arm") throw new Error("touch did not request control");
    controller.noteArmed(arm.armEpoch);
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(document.body);

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: arm.armEpoch + 1,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(document.body);
    expect(imeInput).not.toBe(document.activeElement);
  });

  it("does not open the keyboard from an untapped editable observation", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const { controller } = mountController(undefined);
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.noteArmed(8);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 8,
        documentRevision: 1,
        settledTapId: null,
        editable: true,
      }),
    );

    expect(document.activeElement).toBe(document.body);
  });

  describe.each([
    { press: "a click", native: false },
    { press: "a native touch", native: true },
  ])("$press whose answer never came", ({ native }) => {
    const ARM = 21;

    /** A tap on a page where a field has focus already, or none has. */
    function tappedPage(focusedBefore: boolean) {
      setMobileApp(true);
      setMobileAppPlatform("ios");
      const mounted = mountController({
        readHostIsMac: () => null,
        readNativeTouch: () => native,
      });
      const { controller, overlay } = mounted;
      for (const type of ["focusin", "focusout"]) {
        document.addEventListener(type, controller.noteLocalFocusChange, true);
        onTestFinished(() => {
          document.removeEventListener(
            type,
            controller.noteLocalFocusChange,
            true,
          );
        });
      }
      const tap = (): number => {
        tapAt(overlay, 200, 300);
        return lastTapId(mounted);
      };
      const report = (
        editable: boolean | null,
        settledTapId: number | null,
        documentRevision: number,
      ): void => {
        controller.noteTextFocus(
          textFocusFrame({
            armEpoch: ARM,
            documentRevision,
            settledTapId,
            editable,
          }),
        );
      };
      const sample = (targetToken: string, inputType: string): void => {
        controller.noteTextField(
          field({ targetToken, inputType, mode: "keys", multiline: false }),
        );
      };
      /** A field of the page takes focus: its sample and the page's report. */
      const focusField = (documentRevision: number): void => {
        sample("field-2", "text");
        report(true, null, documentRevision);
      };
      controller.noteTextFocusReady(true);
      controller.noteTextFieldReady(true);
      controller.setVisible(true);
      controller.notePresentedFrame(presentedAt(30));
      controller.noteArmed(ARM);
      if (focusedBefore) sample("field-1", "text");
      report(focusedBefore, null, 1);
      return { ...mounted, tap, report, sample, focusField, tapId: tap() };
    }

    it("opens the keyboard when the page reported the field first", () => {
      const { focusField, imeInput, report, tapId } = tappedPage(false);
      focusField(1);
      expect(document.activeElement).toBe(document.body);

      report(null, tapId, 1);

      expect(document.activeElement).toBe(imeInput);
    });

    it("opens the keyboard when the page reports the field later", () => {
      const { focusField, imeInput, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      expect(document.activeElement).toBe(document.body);

      focusField(1);

      expect(document.activeElement).toBe(imeInput);
    });

    it("opens the keyboard when the field's sample follows the page's report", () => {
      const { imeInput, report, sample, tapId } = tappedPage(false);
      report(null, tapId, 1);
      report(true, null, 1);
      expect(document.activeElement).toBe(document.body);

      sample("field-2", "text");

      expect(document.activeElement).toBe(imeInput);
    });

    it.each([
      { said: "nothing", editable: null },
      { said: "no field", editable: false },
    ])(
      "stays shut when the page said $said and then reports a frame of another site",
      ({ editable }) => {
        const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
        const { report, sample, tapId } = tappedPage(false);
        now.mockReturnValue(1_801);
        report(editable, tapId, 1);

        sample("frame-1", "iframe");
        report(true, null, 1);

        expect(document.activeElement).toBe(document.body);
      },
    );

    it("stays shut when focus went from a field to a frame of another site", () => {
      const { report, sample, tapId } = tappedPage(true);
      report(null, tapId, 1);

      report(true, null, 1);
      expect(document.activeElement).toBe(document.body);
      sample("frame-1", "iframe");

      expect(document.activeElement).toBe(document.body);
    });

    it.each(["before", "after"])(
      "opens during a load on video and stays shut on still pictures, with the report %s the answer",
      (order) => {
        const { controller, focusField, imeInput, report, tap, tapId } =
          tappedPage(false);
        const answered = (id: number): void => {
          if (order === "before") focusField(1);
          report(null, id, 1);
          if (order === "after") focusField(1);
        };
        controller.noteNavState("https://example.com/", false);
        controller.noteNavState("https://example.com/", true);
        answered(tapId);
        expect(document.activeElement).toBe(document.body);

        controller.noteTextField(field({ targetToken: null, inputType: "" }));
        const next = tap();
        controller.setCaptureMode("video");
        answered(next);
        expect(document.activeElement).toBe(imeInput);
      },
    );

    it("opens it once: a field the page focuses afterwards does not", () => {
      const { focusField, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      focusField(1);
      report(false, null, 1);
      expect(document.activeElement).toBe(document.body);

      focusField(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("never opens when the page left the field again before the answer", () => {
      const { focusField, imeInput, report, tapId } = tappedPage(false);
      const opened = vi.fn();
      imeInput.addEventListener("focus", opened);
      focusField(1);
      report(false, null, 1);

      report(null, tapId, 1);

      expect(opened).not.toHaveBeenCalled();
    });

    it("stays shut for a field that had focus before the tap", () => {
      const { report, tapId } = tappedPage(true);

      report(null, tapId, 1);

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut when the page reports a field over ten seconds later", () => {
      const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
      const { focusField, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      now.mockReturnValue(11_001);

      focusField(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut when a new page reports a field", () => {
      const { focusField, report, tapId } = tappedPage(false);
      report(null, tapId, 1);

      focusField(2);

      expect(document.activeElement).toBe(document.body);
    });

    describe("a page that was tapped at 1,000 ms and said no field", () => {
      function answeredAt(answered: number) {
        const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
        const page = tappedPage(false);
        now.mockReturnValue(answered);
        page.report(false, page.tapId, 1);
        return { ...page, now };
      }

      it("opens the keyboard when it was busy and reports the field at once", () => {
        const { focusField, imeInput, now } = answeredAt(1_801);
        expect(document.activeElement).toBe(document.body);
        now.mockReturnValue(1_901);

        focusField(1);

        expect(document.activeElement).toBe(imeInput);
      });

      it("stays shut when it was busy and reports the field later", () => {
        const { focusField, now } = answeredAt(1_801);
        now.mockReturnValue(1_902);

        focusField(1);

        expect(document.activeElement).toBe(document.body);
      });

      it("stays shut when it was not busy", () => {
        const { focusField } = answeredAt(1_800);

        focusField(1);

        expect(document.activeElement).toBe(document.body);
      });
    });

    it("stays shut when a later tap was answered as no field", () => {
      const { focusField, report, tap, tapId } = tappedPage(false);
      report(null, tapId, 1);
      report(false, tap(), 1);

      focusField(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut when the page reports a field with the next finger down", () => {
      const { focusField, overlay, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      fingerDownAt(overlay, 200, 300);

      focusField(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut when that answer came with the next finger already down", () => {
      const mounted = tappedPage(false);
      fingerDownAt(mounted.overlay, 200, 300);
      mounted.report(null, mounted.tapId, 1);
      fingerUpAt(mounted.overlay, 200, 300);
      mounted.report(false, lastTapId(mounted), 1);

      mounted.focusField(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("leaves the keyboard to the next tap's answer when the field's sample comes before it", () => {
      const mounted = tappedPage(false);
      const { imeInput, overlay, report, sample } = mounted;
      report(true, null, 1);
      fingerDownAt(overlay, 200, 300);
      report(null, mounted.tapId, 1);
      fingerUpAt(overlay, 200, 300);

      sample("field-2", "text");
      expect(document.activeElement).toBe(document.body);

      report(true, lastTapId(mounted), 1);
      expect(document.activeElement).toBe(imeInput);
    });

    it("opens the keyboard when a busy page's early answer took the focus from the app's own field", () => {
      const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
      const { focusField, imeInput, overlay, report, tap } = tappedPage(false);
      const message = document.createElement("textarea");
      overlay.parentElement?.append(message);
      message.focus();
      const tapId = tap();
      now.mockReturnValue(1_801);
      report(false, tapId, 1);
      expect(document.activeElement).toBe(document.body);

      focusField(1);

      expect(document.activeElement).toBe(imeInput);
    });

    it("stays shut when the answer takes back what the page reported", () => {
      const now = vi.spyOn(performance, "now").mockReturnValue(1_000);
      const { focusField, report, sample, tapId } = tappedPage(false);
      now.mockReturnValue(1_801);
      focusField(1);
      report(false, tapId, 1);

      sample("field-2", "text");

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut once the person has moved to the tile's own controls", () => {
      const { controller, focusField, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      controller.releaseForwardedPageKeys();

      focusField(1);

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut when a report that names no arm tells of a field", () => {
      const { controller, report, sample, tapId } = tappedPage(false);
      report(null, tapId, 1);
      sample("field-2", "text");

      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: null,
          documentRevision: 1,
          settledTapId: null,
          editable: true,
        }),
      );

      expect(document.activeElement).toBe(document.body);
    });

    it("stays shut when the page reports a field after a reconnect", () => {
      const { controller, report, sample, tapId } = tappedPage(false);
      report(null, tapId, 1);
      controller.noteStreamLost(true);
      controller.noteStreamOpened(false);
      controller.noteTextFocusReady(true);
      controller.noteTextFieldReady(true);
      controller.noteArmed(ARM + 1);
      sample("field-2", "text");

      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: ARM + 1,
          documentRevision: 1,
          settledTapId: null,
          editable: true,
        }),
      );

      expect(document.activeElement).toBe(document.body);
    });

    it("leaves a control the person moved to its focus when the page reports late", () => {
      const { focusField, overlay, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      const menuItem = document.createElement("button");
      overlay.parentElement?.append(menuItem);
      menuItem.focus();

      focusField(1);

      expect(document.activeElement).toBe(menuItem);
    });

    it("leaves the address bar its focus when the page reports late", () => {
      const { focusField, overlay, report, tapId } = tappedPage(false);
      report(null, tapId, 1);
      const address = document.createElement("input");
      address.setAttribute("aria-label", "Browser address");
      overlay.parentElement?.append(address);
      address.focus();

      focusField(1);

      expect(document.activeElement).toBe(address);
    });
  });

  it("closes its owned page keyboard when the local arm is cleared", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(20));
    controller.noteArmed(15);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 15,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    controller.clearLocalArm(false);

    expect(document.activeElement).toBe(document.body);
  });

  it("blurs the proxy a settled tap opened after a matching blank tap on Android", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(22));

    controller.noteArmed(17);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const fieldTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (fieldTap?.kind !== "pointer" || fieldTap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 17,
        documentRevision: 1,
        settledTapId: fieldTap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 17,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: false,
      }),
    );

    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the installed keyboard through intermediate button focus before the matching field answer", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(23));
    controller.noteArmed(18);

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const firstTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (firstTap?.kind !== "pointer" || firstTap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 18,
        documentRevision: 1,
        settledTapId: firstTap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireEvent.pointerDown(overlay, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 1,
    });
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 18,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireEvent.pointerUp(overlay, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 0,
    });
    const secondTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (secondTap?.kind !== "pointer" || secondTap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 18,
        documentRevision: 1,
        settledTapId: secondTap.focusTapId,
        editable: true,
      }),
    );

    expect(document.activeElement).toBe(imeInput);
  });

  it("reconciles latest false when a stale touch release has no focus tap tag", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(26));
    controller.noteArmed(21);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const firstTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (firstTap?.kind !== "pointer" || firstTap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 21,
        documentRevision: 1,
        settledTapId: firstTap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireEvent.pointerDown(overlay, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 1,
    });
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 21,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    // The page scrolls under the finger, so the press is no longer aimed.
    controller.noteFrameArrived(27, {
      offsetTop: 0,
      pageScaleFactor: 1,
      deviceWidth: 800,
      deviceHeight: 600,
      scrollOffsetX: 0,
      scrollOffsetY: 100,
      timestamp: 1,
    });
    fireEvent.pointerUp(overlay, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 0,
    });
    const release = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (release?.kind !== "pointer")
      throw new Error("stale touch did not emit its release");
    expect(release.focusTapId).toBeUndefined();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not apply the first tap's answer or rollback to a second touch", () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(24));
    controller.noteArmed(19);
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();

    fireEvent.pointerDown(overlay, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 1,
    });
    fireEvent.pointerUp(overlay, {
      pointerId: 1,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 0,
    });
    const firstTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (firstTap?.kind !== "pointer" || firstTap.focusTapId === undefined)
      throw new Error("first touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(imeInput);

    fireEvent.pointerDown(overlay, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 1,
    });
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 19,
        documentRevision: 1,
        settledTapId: firstTap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireEvent.pointerUp(overlay, {
      pointerId: 2,
      pointerType: "touch",
      clientX: 200,
      clientY: 300,
      button: 0,
      buttons: 0,
    });
    const secondTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (secondTap?.kind !== "pointer" || secondTap.focusTapId === undefined)
      throw new Error("second touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 19,
        documentRevision: 1,
        settledTapId: secondTap.focusTapId,
        editable: null,
      }),
    );
    expect(document.activeElement).toBe(imeInput);
  });

  it("restores moved address focus immediately on a null answer during composition", async () => {
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(24));
    controller.noteArmed(19);
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(imeInput);

    controller.noteCompositionCapability({
      kind: "compositionCapability",
      hasBinaryPayload: false,
      supported: true,
      target: {
        targetToken: "editable-original",
        aim: { kind: "jpeg", castSequence: 24 },
      },
    });
    fireEvent.compositionStart(imeInput);
    imeInput.value = "字";
    fireEvent(
      imeInput,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        data: "字",
        isComposing: true,
      }),
    );
    expect(sent.some((frame) => frame.kind === "composition")).toBe(false);

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 19,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: null,
      }),
    );
    expect(document.activeElement).toBe(address);

    const compositionCount = sent.filter(
      (frame) => frame.kind === "composition",
    ).length;
    await act(async () => {
      fireEvent.compositionEnd(imeInput, { data: "字" });
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(address);
    expect(sent.filter((frame) => frame.kind === "composition")).toHaveLength(
      compositionCount,
    );
  });

  it("closes a proxy that unexpectedly refocuses after the latest noneditable report", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(25));
    controller.noteArmed(20);
    document.addEventListener("focusin", controller.noteLocalFocusChange, true);
    try {
      fireTap(overlay, { clientX: 200, clientY: 300 });
      const tap = sent.findLast(
        (frame) => frame.kind === "pointer" && frame.type === "up",
      );
      if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
        throw new Error("touch release did not carry its focus tap id");
      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: 20,
          documentRevision: 1,
          settledTapId: tap.focusTapId,
          editable: true,
        }),
      );
      expect(document.activeElement).toBe(imeInput);

      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: 20,
          documentRevision: 1,
          settledTapId: null,
          editable: false,
        }),
      );
      expect(document.activeElement).toBe(document.body);

      imeInput.focus();

      expect(document.activeElement).toBe(document.body);
    } finally {
      document.removeEventListener(
        "focusin",
        controller.noteLocalFocusChange,
        true,
      );
    }
  });

  it("blurs an untapped refocus of the proxy while the latest report is editable", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(27));
    controller.noteArmed(22);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 22,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();
    expect(document.activeElement).toBe(address);

    imeInput.focus();

    expect(document.activeElement).not.toBe(imeInput);
  });

  it.each([
    ["touch-activated tab", "Browser tab", true],
    ["focused toolbar button", "Toolbar action", false],
  ] as const)(
    "lets a matching field tap yield from an unchanged %s",
    (_kind, label, activateByTouch) => {
      setMobileApp(true);
      setMobileAppPlatform("ios");
      const mounted = mountController(undefined);
      const { controller, overlay, imeInput, sent } = mounted;
      controller.noteTextFocusReady(true);
      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: null,
          documentRevision: 1,
          settledTapId: null,
          editable: false,
        }),
      );
      controller.setVisible(true);
      controller.notePresentedFrame(presentedAt(14));
      controller.noteArmed(9);

      const localButton = document.createElement("button");
      localButton.textContent = label;
      overlay.parentElement?.append(localButton);
      if (activateByTouch) {
        fireEvent.pointerDown(localButton, { pointerType: "touch" });
        localButton.focus();
        fireEvent.pointerUp(localButton, { pointerType: "touch" });
        fireEvent.click(localButton);
      } else {
        localButton.focus();
      }
      controller.noteLocalFocusChange();
      expect(document.activeElement).toBe(localButton);

      fireTap(overlay, { clientX: 200, clientY: 300 });
      const tap = sent.findLast(
        (frame) => frame.kind === "pointer" && frame.type === "up",
      );
      if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
        throw new Error("touch release did not carry its focus tap id");
      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: 9,
          documentRevision: 1,
          settledTapId: tap.focusTapId,
          editable: true,
        }),
      );

      expect(document.activeElement).toBe(imeInput);
    },
  );

  it("blurs an unchanged address bar when the matching tap settles non-editable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(15));
    controller.noteArmed(10);
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 10,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: false,
      }),
    );

    expect(document.activeElement).toBe(document.body);
    expect(document.activeElement).not.toBe(imeInput);
  });

  it("hands an unchanged address bar directly to the key input for an editable tap", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(17));
    controller.noteArmed(12);
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    let addressBlurTarget: EventTarget | null | undefined;
    address.addEventListener("focusout", (event) => {
      addressBlurTarget = event.relatedTarget;
    });
    address.focus();
    controller.noteLocalFocusChange();

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 12,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );

    expect(document.activeElement).toBe(imeInput);
    expect(addressBlurTarget).toBe(imeInput);
  });

  it("preserves an unchanged address bar when the matching tap read is unavailable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(18));
    controller.noteArmed(13);
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 13,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: null,
      }),
    );

    expect(document.activeElement).toBe(address);
  });

  it("restores the address editor when an unavailable web tap rolls back gesture focus", () => {
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(19));
    controller.noteArmed(14);
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    expect(document.activeElement).toBe(imeInput);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 14,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: null,
      }),
    );

    expect(document.activeElement).toBe(address);
  });

  it("leaves an installed keyboard open when the tapped read is unavailable", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 16,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(21));
    controller.noteArmed(16);
    fireTap(overlay, { clientX: 200, clientY: 300 });
    const firstTap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (firstTap?.kind !== "pointer" || firstTap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 16,
        documentRevision: 1,
        settledTapId: firstTap.focusTapId,
        editable: true,
      }),
    );
    expect(document.activeElement).toBe(imeInput);

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 16,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: null,
      }),
    );

    expect(document.activeElement).toBe(imeInput);
  });

  it("keeps a late field reply from taking an address bar focused while it was pending", () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const mounted = mountController(undefined);
    const { controller, overlay, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: null,
        documentRevision: 1,
        settledTapId: null,
        editable: false,
      }),
    );
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(16));
    controller.noteArmed(11);

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    const address = document.createElement("input");
    address.setAttribute("aria-label", "Browser address");
    overlay.parentElement?.append(address);
    address.focus();
    controller.noteLocalFocusChange();

    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 11,
        documentRevision: 1,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );

    expect(document.activeElement).toBe(address);
  });

  it("settles an installed Android mouse click from its answer and keeps focus across a drag", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(28));
    controller.noteArmed(23);

    const mouseClick = (clientX: number, clientY: number) => {
      const point = {
        pointerId: 1,
        pointerType: "mouse" as const,
        clientX,
        clientY,
        button: 0,
      };
      fireEvent.pointerDown(overlay, { ...point, buttons: 1 });
      fireEvent.pointerUp(overlay, { ...point, buttons: 0 });
      const tap = sent.findLast(
        (frame) => frame.kind === "pointer" && frame.type === "up",
      );
      if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
        throw new Error("mouse release did not carry its focus tap id");
      return tap;
    };
    const answer = (
      tap: { readonly focusTapId?: number },
      editable: boolean,
    ) => {
      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: 23,
          documentRevision: 1,
          settledTapId: tap.focusTapId ?? null,
          editable,
        }),
      );
    };

    const field = mouseClick(200, 300);
    expect(document.activeElement).not.toBe(imeInput);
    answer(field, true);
    expect(document.activeElement).toBe(imeInput);

    const blank = mouseClick(400, 300);
    expect(blank.focusTapId).not.toBe(field.focusTapId);
    answer(blank, false);
    expect(document.activeElement).not.toBe(imeInput);

    const reopened = mouseClick(200, 300);
    expect(reopened.focusTapId).not.toBe(blank.focusTapId);
    answer(reopened, true);
    expect(document.activeElement).toBe(imeInput);

    const beforeDrag = sent.length;
    const dragFrom = {
      pointerId: 1,
      pointerType: "mouse" as const,
      clientX: 200,
      clientY: 300,
      button: 0,
    };
    fireEvent.pointerDown(overlay, { ...dragFrom, buttons: 1 });
    fireEvent.pointerMove(overlay, {
      ...dragFrom,
      clientX: dragFrom.clientX + 20,
      buttons: 1,
    });
    fireEvent.pointerUp(overlay, {
      ...dragFrom,
      clientX: dragFrom.clientX + 20,
      buttons: 0,
    });
    const drag = sent.slice(beforeDrag);
    const dragUp = drag.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (dragUp?.kind !== "pointer")
      throw new Error("mouse drag did not emit its release");
    expect(dragUp.focusTapId).toBeUndefined();
    expect(
      drag.some((frame) => frame.kind === "pointer" && frame.type === "move"),
    ).toBe(true);
    expect(document.activeElement).toBe(imeInput);
  });

  it("leaves a blurred word's key input hand-off to the next tap's answer", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const mounted = mountController(undefined);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(31));
    controller.noteArmed(29);
    const tapField = (): number => {
      fireTap(overlay, { clientX: 200, clientY: 300 });
      const tap = sent.findLast(
        (frame) => frame.kind === "pointer" && frame.type === "up",
      );
      if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
        throw new Error("touch release did not carry its focus tap id");
      return tap.focusTapId;
    };
    const answer = (settledTapId: number) => {
      controller.noteTextFocus(
        textFocusFrame({
          armEpoch: 29,
          documentRevision: 1,
          settledTapId,
          editable: true,
        }),
      );
    };

    answer(tapField());
    expect(document.activeElement).toBe(imeInput);
    controller.noteCompositionCapability({
      kind: "compositionCapability",
      hasBinaryPayload: false,
      supported: true,
      target: {
        targetToken: "editable-original",
        aim: { kind: "jpeg", castSequence: 31 },
      },
    });
    fireEvent.compositionStart(imeInput);
    imeInput.value = "字";
    fireEvent(
      imeInput,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        data: "字",
        isComposing: true,
      }),
    );
    imeInput.blur();
    const restoredFocus = vi.fn();
    imeInput.addEventListener("focus", restoredFocus);

    const next = tapField();
    expect(restoredFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);

    answer(next);
    expect(document.activeElement).toBe(imeInput);
  });

  it("asks the page nothing for a cursor click whose view moved before release", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const { controller, overlay, sent } = mountController(undefined);
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(33));
    controller.noteArmed(31);
    const point = {
      pointerId: 1,
      pointerType: "mouse" as const,
      clientX: 200,
      clientY: 300,
      button: 0,
    };

    fireEvent.pointerDown(overlay, { ...point, buttons: 1 });
    controller.noteFrameArrived(34, {
      offsetTop: 0,
      pageScaleFactor: 1,
      deviceWidth: 800,
      deviceHeight: 600,
      scrollOffsetX: 0,
      scrollOffsetY: 100,
      timestamp: 1,
    });
    fireEvent.pointerUp(overlay, { ...point, buttons: 0 });

    const release = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (release?.kind !== "pointer")
      throw new Error("the moved click did not emit its release");
    expect(release.focusTapId).toBeUndefined();
  });

  it("takes only a pen's primary press as a tap; its barrel button keeps its button", () => {
    setMobileApp(true);
    setMobileAppPlatform("android");
    const { controller, overlay, sent } = mountController(undefined);
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(35));
    controller.noteArmed(33);
    const pen = (pointerId: number, button: number, buttons: number) => {
      const point = {
        pointerId,
        pointerType: "pen" as const,
        clientX: 200,
        clientY: 300,
        button,
      };
      const before = sent.length;
      fireEvent.pointerDown(overlay, { ...point, buttons });
      fireEvent.pointerUp(overlay, { ...point, buttons: 0 });
      return sent.slice(before).flatMap((frame) =>
        frame.kind === "pointer" && frame.type !== "move"
          ? [
              {
                type: frame.type,
                button: frame.button,
                asksPage: frame.focusTapId !== undefined,
              },
            ]
          : [],
      );
    };

    expect(pen(1, 0, 1)).toEqual([
      { type: "down", button: "left", asksPage: false },
      { type: "up", button: "left", asksPage: true },
    ]);
    expect(pen(2, 2, 2)).toEqual([
      { type: "down", button: "right", asksPage: false },
      { type: "up", button: "right", asksPage: false },
    ]);
  });
});

describe("a tap that moves between fields mid-word keeps the keyboard", () => {
  const ARM_EPOCH = 16;

  function emailField(): Extract<
    BrowserScreencastServerFrame,
    { kind: "textField" }
  > {
    return {
      kind: "textField",
      hasBinaryPayload: false,
      documentToken: "document-1",
      targetToken: "field-1",
      mode: "keys",
      inputType: "email",
      inputMode: null,
      enterKeyHint: null,
      autocapitalize: null,
      autocorrect: null,
      spellcheck: null,
      multiline: false,
      text: "",
      windowStart: 0,
      selectionStart: 0,
      selectionEnd: 0,
      composingStart: null,
      composingEnd: null,
      rect: { x: 100, y: 280, width: 300, height: 40 },
      caret: null,
      appliedSeq: 0,
      refusedSeq: null,
      sampleSeq: 0,
    };
  }

  function answerEditable(mounted: MountedController, tapId: number): void {
    mounted.controller.noteTextFocus(
      textFocusFrame({
        armEpoch: ARM_EPOCH,
        documentRevision: 1,
        settledTapId: tapId,
        editable: true,
      }),
    );
  }

  /** The keyboard up on an email field, with a word "ab" composing on the key input. */
  function wordOnEmailField(mounted: MountedController): void {
    const { controller, overlay, imeInput } = mounted;
    setMobileApp(true);
    setMobileAppPlatform("android");
    controller.noteTextFocusReady(true);
    controller.noteTextFieldReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(31));
    controller.noteArmed(ARM_EPOCH);
    tapAt(overlay, 200, 300);
    answerEditable(mounted, lastTapId(mounted));
    controller.noteTextField(emailField());
    expect(document.activeElement).toBe(imeInput);

    fireEvent.compositionStart(imeInput);
    imeInput.value = "ab";
    fireEvent(
      imeInput,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertCompositionText",
        data: "ab",
        isComposing: true,
      }),
    );
  }

  function expectKeyboardKeptAndWordSentOnce(mounted: MountedController): void {
    const { overlay, imeInput, sent } = mounted;
    tapAt(overlay, 200, 100);
    expect(document.activeElement).toBe(imeInput);

    answerEditable(mounted, lastTapId(mounted));

    expect(document.activeElement).toBe(imeInput);
    expect(
      sent.flatMap((frame) =>
        frame.kind === "insertText" ? [frame.text] : [],
      ),
    ).toEqual(["ab"]);
  }

  it("on a click, keeps the key input active at the press and after the second field's answer, sending the word once", () => {
    const mounted = mountController(undefined);
    wordOnEmailField(mounted);

    expectKeyboardKeptAndWordSentOnce(mounted);
  });

  it("on a native touch, keeps the key input active at the press and after the second field's answer, sending the word once", () => {
    const mounted = mountController({
      readHostIsMac: () => null,
      readNativeTouch: () => true,
    });
    wordOnEmailField(mounted);

    expectKeyboardKeptAndWordSentOnce(mounted);
  });
});

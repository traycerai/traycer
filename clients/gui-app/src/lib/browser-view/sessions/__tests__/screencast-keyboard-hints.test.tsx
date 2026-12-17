import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import {
  armViaGesture,
  fireTap,
  mountController,
  presentedAt,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  field,
  type TextField,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

let samples = 0;

afterEach(() => {
  cleanup();
  setMobileApp(false);
  setMobileAppPlatform(null);
  vi.restoreAllMocks();
});

beforeEach(() => {
  samples = 0;
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    ...matchMedia(query),
    matches: query === "(pointer: coarse)",
  }));
});

/** A phone app on `platform`, its keyboard's proxy focused or not. */
function phone(
  platform: "android" | "ios",
  focused: boolean,
): MountedController {
  setMobileApp(true);
  setMobileAppPlatform(platform);
  const mounted = mountController(undefined);
  mounted.controller.noteTextFieldReady(true);
  if (focused) mounted.imeInput.focus();
  armViaGesture(mounted, 1);
  if (!focused) mounted.imeInput.blur();
  return mounted;
}

/** The page's sample of a field, with the keyboard hints it names. */
function sample(
  mounted: MountedController,
  overrides: Partial<TextField>,
): void {
  samples += 1;
  mounted.controller.noteTextField(field({ sampleSeq: samples, ...overrides }));
}

/** The page names no field: the host's reader has nothing editable focused. */
function sampleNoField(mounted: MountedController): void {
  sample(mounted, {
    targetToken: null,
    mode: "keys",
    inputType: "",
    inputMode: null,
    enterKeyHint: null,
    autocapitalize: null,
    autocorrect: null,
    spellcheck: null,
  });
}

function hintsOf(mounted: MountedController): {
  readonly capitalize: string | null;
  readonly mode: string | null;
} {
  return {
    capitalize: mounted.imeInput.getAttribute("autocapitalize"),
    mode: mounted.imeInput.getAttribute("inputmode"),
  };
}

/** The input mode Android reads from the proxy: no mode, or an unknown one, is the default (""). */
function parsedMode(mounted: MountedController): string {
  const mode = (mounted.imeInput.getAttribute("inputmode") ?? "").toLowerCase();
  return [
    "text",
    "none",
    "decimal",
    "numeric",
    "tel",
    "search",
    "email",
    "url",
  ].includes(mode)
    ? mode
    : "";
}

describe("keyboard hints", () => {
  it("restarts Android's keyboard input when a focused proxy moves to a field with other hints", () => {
    const mounted = phone("android", true);
    sample(mounted, { targetToken: "field-1", autocapitalize: "none" });
    const first = hintsOf(mounted);
    expect(first.capitalize).toBe("none");

    sample(mounted, { targetToken: "field-2" });

    const second = hintsOf(mounted);
    expect(second.capitalize).toBeNull();
    expect(second.mode).not.toBe(first.mode);
  });

  it.each(["TEXT", ""])(
    "restarts Android's keyboard input in the mode Android parses when the page's input mode is %j",
    (pageMode) => {
      const mounted = phone("android", true);
      sample(mounted, {
        targetToken: "field-1",
        inputMode: pageMode,
        autocapitalize: "none",
      });
      const first = parsedMode(mounted);

      sample(mounted, { targetToken: "field-2", inputMode: pageMode });

      expect(mounted.imeInput.getAttribute("autocapitalize")).toBeNull();
      expect(parsedMode(mounted)).not.toBe(first);
    },
  );

  it("restarts Android's keyboard input when keys mode takes the hints away and a field gives them back", () => {
    const mounted = phone("android", true);
    sample(mounted, { targetToken: "field-1" });
    const first = hintsOf(mounted);
    expect(first.capitalize).toBeNull();

    mounted.controller.noteTextFieldReady(false);
    const keys = hintsOf(mounted);
    expect(keys.capitalize).toBe("none");
    expect(keys.mode).not.toBe(first.mode);

    mounted.controller.noteTextFieldReady(true);
    sample(mounted, { targetToken: "field-2" });
    const second = hintsOf(mounted);
    expect(second.capitalize).toBeNull();
    expect(second.mode).not.toBe(keys.mode);
  });

  it("leaves Android's keyboard input running while the same field's hints stay as they are", () => {
    const mounted = phone("android", true);
    sample(mounted, { targetToken: "field-1", text: "a" });
    const first = hintsOf(mounted);

    for (const text of ["ab", "abc", "abcd"]) {
      sample(mounted, { targetToken: "field-1", text });
      expect(hintsOf(mounted)).toEqual(first);
    }
  });

  it("writes the text mode on every sample on iOS", () => {
    const mounted = phone("ios", true);
    sample(mounted, { targetToken: "field-1", autocapitalize: "none" });
    expect(hintsOf(mounted)).toEqual({ capitalize: "none", mode: "text" });

    sample(mounted, { targetToken: "field-2" });

    expect(hintsOf(mounted)).toEqual({ capitalize: null, mode: "text" });
  });

  it("writes the hints but leaves the text mode alone while the proxy is not focused", () => {
    const mounted = phone("android", false);
    sample(mounted, { targetToken: "field-1", autocapitalize: "none" });
    const first = hintsOf(mounted);
    expect(first.capitalize).toBe("none");

    sample(mounted, { targetToken: "field-2" });

    expect(hintsOf(mounted)).toEqual({ capitalize: null, mode: first.mode });
  });

  it("keeps the key relay's hints on the proxy when a sample names no field", () => {
    const mounted = phone("ios", true);
    sample(mounted, {
      targetToken: "field-1",
      autocapitalize: "words",
      autocorrect: true,
    });
    expect(mounted.imeInput.getAttribute("autocapitalize")).toBe("words");

    sampleNoField(mounted);

    expect(mounted.imeInput.getAttribute("autocapitalize")).toBe("none");
    expect(mounted.imeInput.getAttribute("autocorrect")).toBe("off");
    expect(mounted.imeInput.spellcheck).toBe(false);
  });

  it("raises the keyboard with no capitals when the host's answer lands after a sample that named no field", () => {
    const mounted = phone("ios", false);
    const { controller, overlay, imeInput, sent } = mounted;
    controller.noteTextFocusReady(true);
    controller.setVisible(true);
    controller.notePresentedFrame(presentedAt(7));
    const atFocus: Array<string | null> = [];
    imeInput.addEventListener("focus", () => {
      atFocus.push(imeInput.getAttribute("autocapitalize"));
    });

    fireTap(overlay, { clientX: 200, clientY: 300 });
    const tap = sent.findLast(
      (frame) => frame.kind === "pointer" && frame.type === "up",
    );
    if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
      throw new Error("touch release did not carry its focus tap id");
    sampleNoField(mounted);
    expect(atFocus).toEqual([]);
    controller.noteTextFocus({
      kind: "textFocus",
      hasBinaryPayload: false,
      armEpoch: 1,
      documentRevision: 1,
      settledTapId: tap.focusTapId,
      editable: true,
    });
    expect(atFocus).toEqual(["none"]);

    sample(mounted, { targetToken: "field-1", autocapitalize: "off" });

    expect(imeInput.getAttribute("autocapitalize")).toBe("off");
  });

  it("leaves Android's keyboard input running when a sample naming no field follows a field already at the key relay's hints", () => {
    const mounted = phone("android", true);
    sample(mounted, {
      targetToken: "field-1",
      autocapitalize: "none",
      autocorrect: false,
      spellcheck: false,
    });
    const first = hintsOf(mounted);

    sampleNoField(mounted);

    expect(hintsOf(mounted)).toEqual(first);
  });

  it("restarts Android's keyboard input once when a sample naming no field follows a field with other hints", () => {
    const mounted = phone("android", true);
    sample(mounted, { targetToken: "field-1", autocapitalize: "words" });
    const first = hintsOf(mounted);

    sampleNoField(mounted);
    const restarted = hintsOf(mounted);
    expect(restarted.capitalize).toBe("none");
    expect(restarted.mode).not.toBe(first.mode);

    sampleNoField(mounted);
    expect(hintsOf(mounted)).toEqual(restarted);
  });
});

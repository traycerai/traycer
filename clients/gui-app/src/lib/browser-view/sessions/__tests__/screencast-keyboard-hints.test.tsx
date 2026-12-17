import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserFieldHints } from "@traycer/protocol/host/browser/field-reader";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import {
  armViaGesture,
  fireTap,
  mountController,
  presentedAt,
  type MountedController,
  textFocusFrame,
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

/** A text field that asks for none of the keyboard's hints. */
const TEXT_FIELD_HINTS: BrowserFieldHints = {
  inputType: "text",
  inputMode: null,
  enterKeyHint: null,
  autocapitalize: null,
  autocorrect: null,
  spellcheck: null,
};

const WORDS_HINTS: BrowserFieldHints = {
  ...TEXT_FIELD_HINTS,
  autocapitalize: "words",
  autocorrect: true,
  spellcheck: true,
};

interface ProxyAttributes {
  readonly capitalize: string | null;
  readonly correct: string | null;
  readonly spellcheck: boolean | null;
  readonly inputMode: string | null;
  readonly enterKeyHint: string | null;
}

function proxyAttributes(mounted: MountedController): ProxyAttributes {
  const { imeInput } = mounted;
  return {
    capitalize: imeInput.getAttribute("autocapitalize"),
    correct: imeInput.getAttribute("autocorrect"),
    spellcheck: imeInput.hasAttribute("spellcheck")
      ? imeInput.spellcheck
      : null,
    inputMode: imeInput.getAttribute("inputmode"),
    enterKeyHint: imeInput.getAttribute("enterkeyhint"),
  };
}

/**
 * A tap on a field whose answer, carrying `field`, lands after a sample that
 * named no field. Answers the proxy's attributes as each focus lands on it.
 */
function answerAfterNoFieldSample(
  mounted: MountedController,
  field: BrowserFieldHints | null,
): ProxyAttributes[] {
  const { controller, overlay, imeInput, sent } = mounted;
  controller.noteTextFocusReady(true);
  controller.setVisible(true);
  controller.notePresentedFrame(presentedAt(7));
  const atFocus: ProxyAttributes[] = [];
  imeInput.addEventListener("focus", () => {
    atFocus.push(proxyAttributes(mounted));
  });

  fireTap(overlay, { clientX: 200, clientY: 300 });
  const tap = sent.findLast(
    (frame) => frame.kind === "pointer" && frame.type === "up",
  );
  if (tap?.kind !== "pointer" || tap.focusTapId === undefined)
    throw new Error("touch release did not carry its focus tap id");
  sampleNoField(mounted);
  if (atFocus.length > 0)
    throw new Error("the keyboard rose before the answer");
  controller.noteTextFocus({
    ...textFocusFrame({
      armEpoch: 1,
      documentRevision: 1,
      settledTapId: tap.focusTapId,
      editable: true,
    }),
    field,
  });
  return atFocus;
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

  it("raises the keyboard with no capitals when the host's answer carries no hints and lands after a sample that named no field", () => {
    const mounted = phone("ios", false);

    const atFocus = answerAfterNoFieldSample(mounted, null);

    expect(atFocus.map((proxy) => proxy.capitalize)).toEqual(["none"]);

    sample(mounted, { targetToken: "field-1", autocapitalize: "off" });

    expect(mounted.imeInput.getAttribute("autocapitalize")).toBe("off");
  });

  it("raises the keyboard with the hints the field asks for when the answer carries them", () => {
    const mounted = phone("ios", false);

    const atFocus = answerAfterNoFieldSample(mounted, {
      ...TEXT_FIELD_HINTS,
      autocapitalize: "words",
      autocorrect: true,
      spellcheck: true,
    });

    expect(atFocus).toEqual([
      {
        capitalize: "words",
        correct: "on",
        spellcheck: true,
        inputMode: "text",
        enterKeyHint: null,
      },
    ]);
  });

  it("raises the keyboard with the platform's own hints when the field asks for none", () => {
    const mounted = phone("ios", false);

    const atFocus = answerAfterNoFieldSample(mounted, TEXT_FIELD_HINTS);

    expect(atFocus).toEqual([
      {
        capitalize: null,
        correct: null,
        spellcheck: null,
        inputMode: "text",
        enterKeyHint: null,
      },
    ]);
  });

  it("raises the keyboard in an email field's mode and enter key, with no capitals", () => {
    const mounted = phone("ios", false);

    const atFocus = answerAfterNoFieldSample(mounted, {
      ...TEXT_FIELD_HINTS,
      inputType: "email",
      enterKeyHint: "go",
    });

    expect(
      atFocus.map((proxy) => [proxy.inputMode, proxy.enterKeyHint]),
    ).toEqual([["email", "go"]]);
    expect(atFocus.map((proxy) => proxy.capitalize)).toEqual(["none"]);
  });

  it("leaves Android's keyboard input running when the field's sample repeats the hints its answer raised the keyboard with", () => {
    const mounted = phone("android", false);
    const [raised] = answerAfterNoFieldSample(mounted, WORDS_HINTS);
    expect(raised.capitalize).toBe("words");

    sample(mounted, { targetToken: "field-1", ...WORDS_HINTS });

    expect(hintsOf(mounted)).toEqual({
      capitalize: "words",
      mode: raised.inputMode,
    });
  });

  it("restarts Android's keyboard input once when the field's sample changes a hint its answer raised the keyboard with", () => {
    const mounted = phone("android", false);
    const [raised] = answerAfterNoFieldSample(mounted, WORDS_HINTS);

    sample(mounted, {
      targetToken: "field-1",
      ...WORDS_HINTS,
      autocapitalize: "none",
    });
    const restarted = hintsOf(mounted);
    expect(restarted.capitalize).toBe("none");
    expect(restarted.mode).not.toBe(raised.inputMode);

    sample(mounted, {
      targetToken: "field-1",
      ...WORDS_HINTS,
      autocapitalize: "none",
    });
    expect(hintsOf(mounted)).toEqual(restarted);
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

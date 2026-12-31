import { cleanup, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserScreencastClientFrame } from "@traycer/protocol/host/browser/contracts";
import { setMobileAppPlatform } from "@/lib/mobile-app";
import {
  firePointerPress,
  mountController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  loseStream,
  mirroredPhone,
  reopenStream,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  setMobileAppPlatform(null);
  vi.restoreAllMocks();
});

interface ArmRoute {
  readonly route: string;
  readonly claim: () => BrowserScreencastClientFrame | null;
  /** The arm that leaves this way on a viewer that is no phone app. */
  readonly arm: Extract<BrowserScreencastClientFrame, { kind: "arm" }>;
}

const ARM_ROUTES: readonly ArmRoute[] = [
  {
    route: "for a press",
    claim: () => {
      const { overlay, sent } = mountController(undefined);
      firePointerPress(overlay, { clientX: 200, clientY: 300 });
      return sent[0];
    },
    arm: { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
  },
  {
    route: "as a focused stream opens",
    claim: () => {
      const mounted = mountController(undefined);
      loseStream(mounted);
      return mounted.controller.noteStreamOpened(true);
    },
    arm: { kind: "arm", hasBinaryPayload: false, armEpoch: 1 },
  },
  {
    route: "to resume a field after a redial",
    claim: () => {
      const mounted = mirroredPhone();
      loseStream(mounted);
      return reopenStream(mounted);
    },
    arm: {
      kind: "arm",
      hasBinaryPayload: false,
      armEpoch: 2,
      resumeField: { documentToken: "document-1", targetToken: "field-1" },
    },
  },
];

describe("the smallest pinch a screencast arm names", () => {
  describe.each(ARM_ROUTES)("claiming $route", ({ claim, arm }) => {
    it.each([
      { platform: "android", pinchMinSpan: 75.6 },
      { platform: "ios", pinchMinSpan: 44 },
    ] as const)(
      "sends $pinchMinSpan from the $platform app",
      ({ platform, pinchMinSpan }) => {
        setMobileAppPlatform(platform);
        expect(claim()).toEqual({ ...arm, pinchMinSpan });
      },
    );

    it("sends none outside the phone apps", () => {
      const sent = claim();
      expect(sent).toEqual(arm);
      expect(sent).not.toHaveProperty("pinchMinSpan");
    });
  });

  it("sends none on a hover's pre-arm from the Android app", () => {
    setMobileAppPlatform("android");
    const { overlay, sent } = mountController(undefined);

    fireEvent.pointerEnter(overlay);

    expect(sent).toEqual([
      { kind: "preArm", hasBinaryPayload: false, armEpoch: 1 },
    ]);
    expect(sent[0]).not.toHaveProperty("pinchMinSpan");
  });
});

import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { presentedAt } from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  field,
  hardLetter,
  mirroredPhoneOf,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a physical press in a mirrored field", () => {
  it.each(["jpeg", "video"] as const)(
    "sends both halves with only the ordinary %s frame identity",
    (mode) => {
      const snapshot = field({ sampleSeq: 1 });
      const mounted = mirroredPhoneOf(snapshot);
      mounted.controller.notePresentedFrame(presentedAt(17));
      mounted.controller.setCaptureMode(mode);
      mounted.setVideoPainting(mode === "video");
      hardLetter(mounted, "k", "KeyK");

      const press = mounted.sent.flatMap((frame) =>
        frame.kind === "keyboard" && frame.type !== "keyUp"
          ? [
              {
                type: frame.type,
                castSequence: frame.castSequence,
                typing: frame.typing,
              },
            ]
          : [],
      );
      const stamp = {
        castSequence: mode === "jpeg" ? 17 : undefined,
        typing: undefined,
      };
      expect(press).toStrictEqual([
        { type: "rawKeyDown", ...stamp },
        { type: "char", ...stamp },
      ]);
    },
  );
});

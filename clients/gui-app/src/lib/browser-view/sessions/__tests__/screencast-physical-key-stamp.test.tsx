import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as controller from "@/lib/browser-view/sessions/screencast-controller";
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
    "identifies the displayed %s picture on both the down and the character",
    (mode) => {
      const freezeTyping = vi.fn(() => ({ segment: 3, negotiationId: 9 }));
      const create = controller.createScreencastController;
      vi.spyOn(controller, "createScreencastController").mockImplementation(
        (options) => create({ ...options, freezeTyping }),
      );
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
      const stamp =
        mode === "jpeg"
          ? { castSequence: 17, typing: undefined }
          : {
              castSequence: undefined,
              typing: {
                segment: 3,
                negotiationId: 9,
                documentToken: snapshot.documentToken,
                targetToken: snapshot.targetToken,
              },
            };
      expect(press).toStrictEqual([
        { type: "rawKeyDown", ...stamp },
        { type: "char", ...stamp },
      ]);
      expect(freezeTyping).toHaveBeenCalledTimes(mode === "video" ? 1 : 0);
    },
  );
});

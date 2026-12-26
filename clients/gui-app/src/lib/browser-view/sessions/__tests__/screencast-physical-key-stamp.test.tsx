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

  it("keeps the typing picture when a new field repeats the last applied sequence after refusing an older edit", () => {
    const clearTyping = vi.fn();
    const create = controller.createScreencastController;
    vi.spyOn(controller, "createScreencastController").mockImplementation(
      (options) =>
        create({
          ...options,
          readNumberedKeys: () => true,
          freezeTyping: () => ({ segment: 3, negotiationId: 9 }),
          clearTyping,
        }),
    );
    const mounted = mirroredPhoneOf(field({ sampleSeq: 1 }));
    mounted.controller.setCaptureMode("video");
    mounted.setVideoPainting(true);
    hardLetter(mounted, "a", "KeyA");
    hardLetter(mounted, "b", "KeyB");
    hardLetter(mounted, "c", "KeyC");
    expect(
      mounted.sent.flatMap((frame) =>
        frame.kind === "textRead" ? [frame.editSeq] : [],
      ),
    ).toEqual([1, 2, 3]);

    const newField = field({
      documentToken: "document-2",
      targetToken: "field-2",
      sampleSeq: 2,
      appliedSeq: 0,
    });
    clearTyping.mockClear();
    mounted.controller.noteTextField({ ...newField, refusedSeq: 1 });
    mounted.controller.noteTextField({ ...newField, sampleSeq: 3 });
    expect(clearTyping).not.toHaveBeenCalled();

    mounted.controller.noteTextField({
      ...newField,
      sampleSeq: 4,
      appliedSeq: 3,
    });
    expect(clearTyping).toHaveBeenCalledTimes(1);
  });
});

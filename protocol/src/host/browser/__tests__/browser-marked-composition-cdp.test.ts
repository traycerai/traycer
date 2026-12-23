import { describe, expect, it, vi } from "vitest";
import { dispatchMarkedComposition } from "../cdp-dispatch";

describe("marked composition CDP dispatch", () => {
  it("sends full snapshots, clears the mark with empty text and inserts final text once", async () => {
    const send = vi.fn().mockResolvedValue({});

    await dispatchMarkedComposition(send, {
      kind: "update",
      text: "か",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await dispatchMarkedComposition(send, {
      kind: "update",
      text: "か🙂",
      selectionStart: 1,
      selectionEnd: 3,
    });
    await dispatchMarkedComposition(send, {
      kind: "update",
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
    await dispatchMarkedComposition(send, { kind: "cancel" });
    await dispatchMarkedComposition(send, { kind: "commit", text: "仮名" });

    expect(send.mock.calls).toEqual([
      [
        "Input.imeSetComposition",
        { text: "か", selectionStart: 1, selectionEnd: 1 },
      ],
      [
        "Input.imeSetComposition",
        { text: "か🙂", selectionStart: 1, selectionEnd: 3 },
      ],
      [
        "Input.imeSetComposition",
        { text: "", selectionStart: 0, selectionEnd: 0 },
      ],
      [
        "Input.imeSetComposition",
        { text: "", selectionStart: 0, selectionEnd: 0 },
      ],
      ["Input.insertText", { text: "仮名" }],
    ]);
  });
});

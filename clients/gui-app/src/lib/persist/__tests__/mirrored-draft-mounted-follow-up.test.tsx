import { act, cleanup, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import {
  confirmTaskMessage,
  openChatWithMainAuth,
} from "./chat-draft-send-recovery.fixture";
import {
  address,
  composerDoc,
  createMirroredDraftDeliveryHarness,
} from "./mirrored-draft-delivery-test-support";
import { mountSubmit } from "./mirrored-draft-mounted-submit-support";

const harness = createMirroredDraftDeliveryHarness();

it.each([
  "immediately",
  "after acknowledgement",
  "after editing",
  "after switching back",
  "/btw",
  "/side",
] as const)(
  "sends a second message once from the same desktop editor %s",
  async (when) => {
    const { main, renderer } = await openChatWithMainAuth(harness);
    const mounted = await mountSubmit(renderer);
    const { view } = mounted.editor;
    const write = (text: string) => {
      mounted.beginComposerInput(view);
      view.dispatch(view.state.tr.insertText(text));
    };
    const submit = () => mounted.result.current.submitDraft("enter");
    try {
      mounted.setActive(true);
      act(() => write("first"));
      act(submit);
      const first = mounted.messageIds[0];
      if (!first) throw new Error("first send was not accepted");
      await act(async () => main.flush());
      expect(mounted.box.textContent).toBe("");
      const side = when === "/btw" || when === "/side";
      const question = side ? when + " second" : "second";
      act(() => {
        write(question);
        if (when === "immediately") submit();
      });
      act(() => confirmTaskMessage(renderer, first));
      await act(async () => main.flush());
      if (when === "after editing") act(() => write("!"));
      if (when === "after switching back") {
        mounted.setActive(false);
        mounted.setActive(true);
        expect(screen.getByRole("textbox", { name: "test" })).toBe(mounted.box);
      }
      if (side) {
        const draft = renderer.composer.readComposerDraftSnapshot(address);
        expect(draft.draftId).toEqual(expect.any(String));
        act(submit);
        expect(mounted.sideDrafts).toEqual([draft.draftId]);
        expect(mounted.sentContents).toEqual(["first"]);
        return;
      }
      if (when !== "immediately") act(submit);
      const second = when === "after editing" ? "second!" : "second";
      expect(mounted.sentContents).toEqual(["first", second]);
      expect(mounted.sourceContents).toEqual([
        composerDoc("first"),
        composerDoc(second),
      ]);
      expect(mounted.results).toEqual([first, expect.any(String)]);
      expect(
        renderer.session.sent.filter((frame) => frame.kind === "send"),
      ).toHaveLength(2);
      expect(mounted.box.textContent).toBe("");
    } finally {
      cleanup();
    }
  },
);

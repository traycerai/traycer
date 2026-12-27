import { act, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  composerDoc,
  identity,
} from "./mirrored-draft-delivery-test-support";
import { harness, snapshot, twoWindows } from "./unsent-window-test-support";

it.each(["unchanged", "changed"] as const)(
  "handles late delivery of a recovered prompt (%s) across desktop reload and a sibling",
  async (variant) => {
    const { main, ledger, saved, a, b, id, first } =
      await twoWindows("desktop");
    const newer = composerDoc("another prompt");
    act(() =>
      a.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, newer, null),
    );
    await act(() => main.flush());
    await act(() => Promise.resolve(first.press("edit")));
    const original = {
      type: "doc",
      content: [...(MESSAGE_CONTENT.content ?? []), ...newer.content],
    };
    expect(first.draft()).toEqual(original);
    const changed = {
      type: "doc",
      content: [...composerDoc("changed").content, ...newer.content],
    };
    if (variant === "changed")
      act(() => {
        a.composer.useComposerDraftStore
          .getState()
          .setSnapshot(address, changed, null);
        a.composer.recordComposerAuthoredEdit(address);
      });
    await act(() => main.flush());
    const current = variant === "changed" ? changed : original;
    const sibling = () => b.composer.readComposerDraftSnapshot(address).content;
    await waitFor(() => expect(sibling()).toEqual(current));
    a.session.handle.dispose();
    const reloaded = await harness.openRendererBeforeSnapshot(
      main,
      ledger,
      "w1",
      saved,
    );
    snapshot(reloaded);
    const draft = () =>
      reloaded.composer.readComposerDraftSnapshot(address).content;
    expect(draft()).toEqual(current);
    act(() =>
      reloaded.session.callbacks().onMessageAccepted({
        ...base,
        kind: "messageAccepted",
        message: {
          role: "user",
          messageId: id,
          sender: { type: "user", userId: identity.userId },
          message: {
            kind: "user",
            content: MESSAGE_CONTENT,
            browserAnnotations: [],
          },
          timestamp: 2,
          sessionAnchor: null,
        },
      }),
    );
    await act(() => main.flush());
    const expected = variant === "changed" ? changed : newer;
    expect(draft()).toEqual(expected);
    await waitFor(() => expect(sibling()).toEqual(expected));
    expect(
      reloaded.session.sent.filter((frame) => frame.kind === "send"),
    ).toEqual([]);
  },
);

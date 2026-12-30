import { act, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  composerDoc,
  identity,
} from "./mirrored-draft-delivery-test-support";
import {
  controls,
  harness,
  lose,
  snapshot,
  twoWindows,
} from "./unsent-window-test-support";

it.each(["unchanged", "changed", "refused retry above"] as const)(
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
    const refused = composerDoc("refused");
    if (variant === "refused retry above") {
      const session = a.session;
      const dispatch = () =>
        session.handle.store.getState().sendMessage({
          content: sendable(refused),
          sender: { type: "user", userId: identity.userId },
          settings: PICKED_SETTINGS,
          attachments: [],
          deliveryPolicy: "auto",
          restore: { content: refused, browserAnnotations: [] },
        });
      act(() => {
        dispatch();
      });
      act(() => lose(a));
      const frame = session.sent.filter((f) => f.kind === "send").at(-1);
      if (!frame || frame.messageId === id)
        throw new Error("Expected the second prompt");
      const second = await controls(a, frame.messageId);
      await act(() => Promise.resolve(second.press("retry")));
      const retries = session.sent.filter(
        (f) => f.kind === "send" && f.messageId === frame.messageId,
      );
      expect(retries).toHaveLength(2);
      act(() =>
        session.callbacks().onActionAck({
          ...base,
          kind: "actionAck",
          action: "send",
          clientActionId: frame.clientActionId,
          status: "rejected",
          code: "SEND_REFUSED",
          reason: "folder unavailable",
          backgroundStopTaskIds: [],
          token: null,
        }),
      );
      await waitFor(() => expect(second.retrying()).toBe(false));
      await act(() => Promise.resolve(second.press("edit")));
    }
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
    const prefix = variant === "refused retry above" ? refused.content : [];
    const current =
      variant === "changed"
        ? changed
        : { ...original, content: [...prefix, ...original.content] };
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
    const expected =
      variant === "changed"
        ? changed
        : { ...newer, content: [...prefix, ...newer.content] };
    expect(draft()).toEqual(expected);
    await waitFor(() => expect(sibling()).toEqual(expected));
    expect(
      reloaded.session.sent.filter((frame) => frame.kind === "send"),
    ).toEqual([]);
  },
);

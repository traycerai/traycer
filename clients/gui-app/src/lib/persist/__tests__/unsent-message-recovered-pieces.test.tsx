import { act } from "@testing-library/react";
import { it, expect } from "vitest";
import { appendBlocks } from "@/lib/composer/composer-blocks";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { annotationRecord } from "./chat-draft-send-recovery.fixture";
import {
  address,
  base,
  composerDoc,
  identity,
} from "./mirrored-draft-delivery-test-support";
import {
  controls,
  waitingEdit,
  harness,
  lose,
  snapshot,
} from "./unsent-window-test-support";

it.each([
  "annotation first",
  "annotation last",
  "appended follow-up",
  "appended over trailing paragraph",
  "changed words",
] as const)(
  "removes only unchanged pieces on late delivery across desktop reload (%s)",
  async (order) => {
    const { main, ledger, renderer: a } = await harness.start();
    const append =
      order === "appended follow-up" ||
      order === "appended over trailing paragraph";
    const annotations = append ? [] : [annotationRecord("a".repeat(64))];
    const next = composerDoc("next");
    const empty = order === "annotation first" || order === "annotation last";
    const content = {
      type: "doc",
      content: [
        ...(empty ? [] : composerDoc("original").content),
        ...(empty || order === "appended over trailing paragraph"
          ? [{ type: "paragraph" }]
          : []),
      ],
    };
    const sender = { type: "user" as const, userId: identity.userId };
    const sent = a.session.handle.store.getState().sendMessage({
      content: sendable(content),
      sender,
      settings: PICKED_SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: { content, browserAnnotations: annotations },
    });
    if (!sent) throw new Error("expected send");
    lose(a);
    const row = await controls(a, sent.messageId);
    const drafts = a.composer.useComposerDraftStore.getState();
    if (order === "annotation last")
      act(() => drafts.replaceDraft(address, next, null));
    await act(() => main.flush());
    await act(() => Promise.resolve(row.press("edit")));
    expect(
      a.composer.readComposerDraftSnapshot(address).browserAnnotations,
    ).toEqual(annotations);
    const current = row.draft();
    if (order === "annotation first") {
      const waiting = await waitingEdit(a, next);
      act(() => {
        expect(waiting.edit()).toBe(true);
      });
    }
    if (append)
      act(() =>
        drafts.replaceDraft(address, appendBlocks(current, next.content), null),
      );
    if (order === "changed words")
      act(() => {
        drafts.setSnapshot(address, next, null);
        a.composer.recordComposerAuthoredEdit(address);
      });
    await act(() => main.flush());
    a.session.handle.dispose();
    const reopen = async () => {
      const renderer = await harness.openRendererBeforeSnapshot(
        main,
        ledger,
        "w1",
        null,
      );
      snapshot(renderer);
      return renderer;
    };
    const b = await reopen();
    expect(
      b.composer.readComposerDraftSnapshot(address).browserAnnotations,
    ).toEqual(annotations);
    act(() =>
      b.session.callbacks().onMessageAccepted({
        ...base,
        kind: "messageAccepted",
        message: {
          role: "user",
          messageId: sent.messageId,
          sender,
          message: { kind: "user", content, browserAnnotations: annotations },
          timestamp: 2,
          sessionAnchor: null,
        },
      }),
    );
    await act(() => main.flush());
    b.session.handle.dispose();
    const c = await reopen();
    expect(c.composer.readComposerDraftSnapshot(address)).toMatchObject({
      content: next,
      browserAnnotations: [],
    });
  },
);

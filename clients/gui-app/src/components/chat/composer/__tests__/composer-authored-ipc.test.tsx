import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  address,
  createMirroredDraftDeliveryHarness,
  mountEchoHost,
  target,
} from "@/lib/persist/__tests__/mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();

it("admits each typed edit in one main call, including the first, and mirrors the latest text", async () => {
  const { renderer } = await harness.start();
  const host = mountEchoHost(renderer, target.hostId);
  harness.cleanup.push(() =>
    renderer.mirror.releaseDraftMirrorSession(target.hostId),
  );
  await host.subscribed;
  const { ComposerDraftEditorHarness } =
    await import("./composer-draft-test-support");
  const { editorOf, editableIn } =
    await import("./composer-editor-dom-support");
  const ready = Promise.withResolvers<void>();
  const mounted = render(
    <ComposerDraftEditorHarness
      {...address}
      hostId={target.hostId}
      editorRef={{ current: null }}
      selectionRef={{ current: null }}
      isActive={false}
      onReady={ready.resolve}
    />,
  );
  harness.cleanup.push(mounted.unmount);
  await ready.promise;
  const { view } = editorOf(editableIn(mounted.container));
  const sync = vi.spyOn(renderer.landingSends, "call");
  const counts: number[] = [];
  act(() => {
    view.focus();
    for (const text of "abc") {
      const before = sync.mock.calls.length;
      const { from, to } = view.state.selection;
      const insert = () => view.state.tr.insertText(text);
      const handled = view.someProp("handleTextInput", (handler) =>
        handler(view, from, to, text, insert),
      );
      if (!handled) view.dispatch(insert());
      counts.push(sync.mock.calls.length - before);
    }
  });
  const row = renderer.composer.readComposerDraftSnapshot(address);
  expect(row.draftEditId).toBeDefined();
  expect(view.state.doc.textContent).toBe("abc");
  expect(counts).toEqual([1, 1, 1]);
  await act(() => host.session.flush(null));
  expect(host.upserts).toMatchObject([
    { draftId: row.draftId, portable: { content: row.content } },
  ]);
});

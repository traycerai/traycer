import { waitFor } from "@testing-library/react";
import { expect, onTestFinished } from "vitest";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";

/** A tab that shows a published copy, which the tile inside it stands in for. */
export const COPY_TAB_ID = "inst-tab-showing-copy";

/** The tabs a jump waits for from here on, in the order they were first seen. */
export function watchParkedTabs(): ReadonlySet<string> {
  const tabs = new Set<string>();
  onTestFinished(
    useChatTranscriptJumpStore.subscribe((state) => {
      for (const id of Object.keys(state.requestsByTab)) tabs.add(id);
    }),
  );
  return tabs;
}

/** Nothing is left to jump, and the copy's tab is the only one that was asked. */
export async function expectTakenByCopysTab(
  parkedTabs: ReadonlySet<string>,
): Promise<void> {
  expect([...parkedTabs]).toEqual([COPY_TAB_ID]);
  await waitFor(() => {
    expect(useChatTranscriptJumpStore.getState().requestsByTab).toEqual({});
  });
}

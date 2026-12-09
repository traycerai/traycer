import { homeMocks } from "./home-page-test-mocks";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HomePage } from "@/components/home/home-page";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";

/**
 * The Start Page in a desktop window that hears another window's Clear local
 * app state. Owner rulings: "All windows show the clear" and "Clear them in
 * every window". The window that acted reloads with no landing draft; this
 * one shows the same at once: its composer remounts on no draft, a new
 * editor with nothing typed in it and no undo history. The real
 * `LandingDraftSurface` keys the composer; the composer records its mounts.
 */

function landingText(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

let main: DesktopStateTestMain | null = null;

beforeEach(() => {
  homeMocks.composerCommits.length = 0;
  homeMocks.nextInstanceId = 0;
  window.localStorage.clear();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  draftRuntimeRegistry.resetForTesting();
  useSelectionAuthorityStore.setState({
    attached: true,
    effectiveHostId: "host-home",
    servingPeer: { kind: "computer", hostId: "host-home" },
  });
});

afterEach(async () => {
  cleanup();
  useSelectionAuthorityStore.setState({
    attached: false,
    effectiveHostId: null,
    servingPeer: null,
  });
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  await main?.close();
  main = null;
});

it("remounts the composer on no draft when its window hears another window's Clear, and its next write keeps only what is typed after it", async () => {
  const clearing = await DesktopStateTestMain.create();
  main = clearing;
  await openDesktopPreferences(clearing.bridge);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <HomePage />
    </QueryClientProvider>,
  );
  const commits = () =>
    homeMocks.composerCommits.filter((c) => c.phase === "commit");
  // The composer's first keystroke makes its draft under the key it was
  // mounted with, so the editor is not remounted as the draft binds.
  const draftId = commits().at(-1)?.pendingCreateId ?? null;
  if (draftId === null) throw new Error("the composer mounted with no key");
  act(() => {
    useLandingDraftStore.getState().createDraftWithId(draftId, null);
    useLandingDraftStore
      .getState()
      .setDraftContent(draftId, landingText("before the clear"), null);
  });
  const bound = commits().at(-1);
  expect(bound?.draftId).toBe(draftId);
  expect(bound?.effectiveKey).toBe(draftId);
  const before = homeMocks.composerCommits.length;

  await act(async () => {
    await clearing.service.clear({ requestId: "clear" });
  });

  expect(useLandingDraftStore.getState().drafts).toEqual([]);
  const afterClear = homeMocks.composerCommits.slice(before);
  expect(
    afterClear.filter((c) => c.phase === "unmount").map((c) => c.instanceId),
  ).toEqual([bound?.instanceId]);
  expect(afterClear.filter((c) => c.phase === "mount")).toHaveLength(1);
  const cleared = commits().at(-1);
  expect(cleared?.draftId).toBeNull();
  expect(cleared?.effectiveKey).not.toBe(draftId);

  // The new composer's write, through the real draft runtime: a new draft,
  // holding only what it wrote.
  fireEvent.click(screen.getByTestId("landing-change-twice"));
  const drafts = useLandingDraftStore.getState().drafts;
  expect(drafts.map((draft) => draft.id)).not.toContain(draftId);
  expect(
    drafts.map((draft) =>
      extractPlainTextFromComposerJSONContent(draft.content),
    ),
  ).toEqual(["second draft"]);
  queryClient.clear();
});

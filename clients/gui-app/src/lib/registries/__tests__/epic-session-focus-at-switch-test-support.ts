/**
 * The artifact tile's editor, mounted while the task moves between the pool and
 * the person's computer, for the `epic-session-focus-at-switch-pool-to-computer`
 * and `epic-session-focus-at-switch-guards-and-rollout` suites: the surfaces the
 * tile reaches that these suites do not exercise are stubbed, and the release
 * world is fresh for each case. Import it before anything that imports the
 * tile, so its stubs are registered first.
 */
import { cleanup } from "@testing-library/react";
import { expect, vi } from "vitest";
import { prepareHeldBodyReleaseWorld } from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import {
  openFocusRig,
  type FocusRig,
} from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-router")>();
  return { ...actual, useNavigate: () => () => Promise.resolve() };
});

vi.mock("@/lib/epic-selectors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useEpicCommentsHaveNoUsableRoom: () => false };
});
vi.mock("@/components/comments", () => ({
  FloatingDraftPopover: () => null,
  ThreadAnchorHoverPopover: () => null,
}));
vi.mock("@/hooks/comments/use-activate-comment-thread", () => ({
  useActivateCommentThread: () => () => undefined,
}));
vi.mock("@/hooks/comments/use-epic-comment-threads", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/comments/use-epic-comment-threads")
    >();
  return {
    ...actual,
    useEpicCommentThreadsForClient: () => ({
      data: undefined,
      dataUpdatedAt: 0,
    }),
  };
});
vi.mock("@/hooks/comments/use-lane-comment-threads", () => ({
  resolveArtifactCommentThreads: () => ({ threads: null }),
  useEpicLaneCommentThreads: () => null,
  useEpicLaneCommentThreadsDroppedAt: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/lib/attachments/use-artifact-attachment-scope-value", () => ({
  useArtifactAttachmentScopeValue: () => null,
}));
vi.mock("@/lib/comments/comment-editor-registry", () => ({
  registerCommentEditor: () => () => undefined,
}));
vi.mock("@/lib/comments/start-comment-draft", () => ({
  startCommentDraft: () => ({ started: false }),
}));
vi.mock("@/components/epic-canvas/tile-find/tile-find-adapter-context", () => ({
  useRegisterTileFindAdapter: () => undefined,
}));
vi.mock(
  "@/components/epic-canvas/renderers/use-artifact-doc-title-follow",
  () => ({
    useArtifactDocTitleFollow: () => undefined,
  }),
);
vi.mock("@/components/epic-canvas/renderers/use-artifact-link-opener", () => ({
  useArtifactLinkOpener: () => ({ openLink: () => undefined }),
}));
vi.mock(
  "@/components/epic-canvas/renderers/artifact-quote/artifact-quote-popover",
  () => ({
    ArtifactQuotePopover: () => null,
  }),
);
vi.mock(
  "@/components/epic-canvas/renderers/artifact-quote/use-artifact-quote-surface",
  () => ({
    useArtifactQuoteSurface: () => ({
      isOpen: false,
      snapshot: null,
      action: null,
      actions: {
        quoteToChat: () => undefined,
        quoteToNewChat: () => undefined,
      },
      dismiss: () => undefined,
    }),
  }),
);
vi.mock("@/hooks/artifacts/use-artifact-image-paste", () => ({
  useArtifactImagePaste: () => ({ supported: false, paste: {} }),
}));

export const CURRENT_MINORS = { pool: 5, computer: 5 };
export const BASE = "published words";

let restoreWorld: (() => void) | null = null;
let serial = 0;

/** Before each case: the registry, workers and stores the rig drives, fresh. */
export function openFocusWorld(): void {
  restoreWorld = prepareHeldBodyReleaseWorld();
}

/** After each case: the tile unmounted and what the world replaced, put back. */
export function closeFocusWorld(): void {
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
}

/** The rig for case `number`, on the pool, with every server at the current minors. */
export function openNumbered(
  number: number,
  paragraphs: readonly string[],
  companionParagraphs: readonly string[] | undefined,
): Promise<FocusRig> {
  return openFocusRig({
    name: `focus-${String(number)}`,
    paragraphs,
    ...(companionParagraphs === undefined ? {} : { companionParagraphs }),
    minors: CURRENT_MINORS,
    staysOnComputer: false,
  });
}

export function open(
  paragraphs: readonly string[],
  companionParagraphs: readonly string[] | undefined,
): Promise<FocusRig> {
  serial += 1;
  return openNumbered(serial, paragraphs, companionParagraphs);
}

/** The person typed `keys` at the caret, the pool answered them and then left. */
export async function typedAndAnswered(
  rig: FocusRig,
  keys: string,
): Promise<void> {
  await rig.press(keys);
  await rig.poolAnswersAll(72);
  await rig.servers.poolLeaves();
}

export function expectInTheEditor(rig: FocusRig): void {
  expect(rig.focusOwner(), "the editor still has the focus").toBe("editor");
}

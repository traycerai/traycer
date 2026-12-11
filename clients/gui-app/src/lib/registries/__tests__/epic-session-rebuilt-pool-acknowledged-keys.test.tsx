import * as Y from "yjs";
import { cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  paragraphBodyDoc,
  prepareHeldBodyReleaseWorld,
} from "@/lib/registries/test-support/epic-session-held-body-release-rig";
import { openFocusRig } from "@/lib/registries/test-support/epic-session-focus-at-switch-rig";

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

let restoreWorld: (() => void) | null = null;

beforeEach(() => {
  restoreWorld = prepareHeldBodyReleaseWorld();
});

afterEach(() => {
  cleanup();
  restoreWorld?.();
  restoreWorld = null;
});

/**
 * Two acknowledged keys ("AB") typed before the move, then 150 held keys. The
 * pool's copy is rebuilt: the same text under independent Yjs identities. The
 * person typed "AB" once; the window and the pool's saved copy hold it once.
 */
it("keeps two acknowledged keys once when the pool's paragraph is rebuilt", async () => {
  const count = 150;
  const paragraph = "abcdefghij".repeat(825);
  const rig = await openFocusRig({
    name: "held-typing-rebuilt-pool-ab",
    paragraphs: [paragraph],
    minors: { computer: 6, pool: 6 },
    staysOnComputer: true,
    sourcePosition: 57,
  });
  await rig.clickInto(0, paragraph.length);
  await rig.typeKeys("AB");
  const { servers } = rig;
  await servers.send();
  await servers.sameComputerAnswers();
  const saved = servers.saveSourceSeed(57);
  const independent = paragraphBodyDoc(
    servers.artifactId,
    [paragraph + "AB"],
    28_439,
  );
  const seed = { ...saved, update: Y.encodeStateAsUpdate(independent) };
  independent.destroy();
  servers.sameComputerAway();
  for (let index = 0; index < count; index++) await rig.typeKeys("x");
  const expected = [paragraph + "AB" + "x".repeat(count)];
  expect(rig.text()).toEqual(expected);
  const pool = await servers.openPoolFromComputer(seed);
  await pool.deliverSeed();
  await waitFor(async () => {
    await servers.send();
    expect(pool.writes()).toBeGreaterThanOrEqual(1);
  });
  await pool.acknowledgeWrites();
  await waitFor(async () => {
    await servers.send();
    expect(servers.snapshot().unsynced).toBe(false);
  });
  const short = (texts: readonly string[]) =>
    texts.map((text) => text.replace(paragraph, "<P>"));
  expect(short(rig.text())).toEqual(short(expected));
  expect(short(pool.saved())).toEqual(short(expected));
  expect(servers.snapshot().retained).toBe(0);
}, 30_000);

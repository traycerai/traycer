/**
 * What is written in the box, and what a hidden tile does, before the host says
 * yes: the chat's computer gets the draft only after it.
 */
import "./chat-tile-queue-edit-stubs";
import "./chat-tile-opening-text-stubs";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import {
  advanceLegendListTime,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  editorOf,
  typeInto,
} from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { appendQuoteToDraft } from "@/components/chat/quote/append-quote-to-draft";
import type { DraftDocument } from "@traycer/protocol/host";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  composerDocument,
  typed,
} from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  computerDrafts,
  mirrorComputer,
} from "@/lib/drafts/__tests__/listing-draft-host";
import { storageKeys } from "@/lib/drafts/interview-draft-legacy";
import { heldComposerDraftKeyPrefix } from "@/lib/persist/keys";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import * as draftMirror from "@/lib/drafts/draft-mirror-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EMPTY_COMPOSER_DRAFT,
  recordComposerAuthoredEdit,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { scrollTop } from "./chat-tile-focused-jump-scene";
import {
  answerAll,
  cleanUpPagedTileTest,
  connect,
  listRows,
  NEWEST,
  resetPagedTileTest,
  rowId,
  rowsOnScreen,
  streams,
} from "./chat-tile-paged-scene";
import { setEvictedTilePaneVisible } from "./chat-tile-evicted-send-pane-visibility-state";
import { CHAT_ARTIFACT } from "./chat-tile-queue-edit-harness";
import {
  ADDRESS,
  TYPED,
  VIEWS,
  box,
  openOnText,
  sayNo,
  sayYes,
} from "./chat-tile-opening-text-scene";

const transcript = vi.hoisted(() => ({ holdsText: false }));

// Notes whether the tile still hands the text to its transcript.
vi.mock("@/stores/chats/use-transcript-on-screen", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/stores/chats/use-transcript-on-screen")
    >();
  return {
    ...actual,
    useTranscriptOnScreen: (
      ...args: Parameters<typeof actual.useTranscriptOnScreen>
    ) => {
      transcript.holdsText = args[2] !== null;
      return actual.useTranscriptOnScreen(...args);
    },
  };
});

const SAVED = "saved-draft";

/** The text the chat's computer has as this person's draft of the chat. */
function savedDraft(): DraftDocument {
  return {
    ...composerDocument(SAVED, 1, ADDRESS),
    ownerHostId: CHAT_ARTIFACT.hostId,
    adoption: { state: "adopted", hostId: CHAT_ARTIFACT.hostId },
  };
}

/** Joins the chat's computer, which has `held`, for the person's drafts. */
async function mirrorDrafts(held: readonly DraftDocument[]) {
  installFreshIndexedDb();
  onTestFinished(resetDraftMirrorCoordinatorForTests);
  const userId = useAuthStore.getState().contextMetadata?.userId;
  if (userId === undefined) throw new Error("expected a signed-in person");
  const computer = computerDrafts(CHAT_ARTIFACT.hostId, userId);
  for (const document of held) computer.rows.set(document.draftId, document);
  const { session, listed } = mirrorComputer(draftMirror, computer);
  await listed;
  return {
    /** The texts the computer was sent. */
    sent: (): readonly string[] =>
      computer.upserts.map((write) => JSON.stringify(write.portable)),
    computer,
    /** Another device saved `text` as the draft `held` meanwhile. */
    savedElsewhere: (held: DraftDocument, text: string): void => {
      if (held.kind !== "chat-composer")
        throw new Error("expected a chat's draft");
      computer.rows.set(held.draftId, {
        ...held,
        revision: held.revision + 1,
        lastTouchedAt: held.lastTouchedAt + 1,
        portable: { ...held.portable, content: typed(text) },
      });
    },
    /** A listing after a reconnect also sends every draft that is not saved. */
    reconnect: async (): Promise<void> => {
      await session.refresh();
      await advanceLegendListTime(5_000);
    },
  };
}

beforeEach(resetPagedTileTest);
afterEach(() => {
  vi.restoreAllMocks();
  cleanUpPagedTileTest();
});

describe("a tile hidden before the host answers", () => {
  it("has the chat's own rows when it shows again, and lets go of the text before", async () => {
    const { stream, chat } = await openOnText(VIEWS[0]);
    const top = scrollTop();
    setEvictedTilePaneVisible(false);
    expect(transcript.holdsText).toBe(true);

    sayYes(stream, chat);
    await advanceLegendListTime(100);
    expect(transcript.holdsText).toBe(false);

    setEvictedTilePaneVisible(true);
    await answerAll(stream, chat);
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(scrollTop()).toBe(top);
  });

  it("lets go of the text at a refusal, and shows none of it again", async () => {
    const { stream } = await openOnText(VIEWS[0]);
    setEvictedTilePaneVisible(false);

    sayNo(stream);
    await advanceLegendListTime(100);
    expect(transcript.holdsText).toBe(false);
    expect(listRows()).toBe(0);

    setEvictedTilePaneVisible(true);
    await settleLegendList();
    expect(listRows()).toBe(0);
  });

  it("sends what was typed in it to the chat's computer at the yes", async () => {
    const { sent } = await mirrorDrafts([]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    setEvictedTilePaneVisible(false);
    await advanceLegendListTime(5_000);
    expect(sent()).toEqual([]);

    sayYes(stream, chat);
    await advanceLegendListTime(5_000);
    expect(sent()).toEqual([expect.stringContaining(TYPED)]);
  });
});

describe("what is written before the host says yes", () => {
  it.each([
    { has: "no draft of the chat", held: [] },
    { has: "a draft of the chat", held: [savedDraft()] },
  ])(
    "reaches the chat's computer once, after the yes: it has $has",
    async ({ held }) => {
      const { sent, reconnect } = await mirrorDrafts(held);
      const { stream, chat } = await openOnText(VIEWS[0]);
      typeInto(box(), TYPED);
      await reconnect();
      expect(sent()).toEqual([]);

      sayYes(stream, chat);
      await answerAll(stream, chat);
      await advanceLegendListTime(5_000);

      expect(sent()).toEqual([expect.stringContaining(TYPED)]);
      await reconnect();
      expect(sent()).toHaveLength(1);
      typeInto(box(), " again");
      await advanceLegendListTime(5_000);
      expect(sent()).toHaveLength(2);
    },
  );

  it("stays on this device after a refusal, and reaches the computer once the chat opens", async () => {
    const { sent, reconnect } = await mirrorDrafts([savedDraft()]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);

    sayNo(stream);
    await settleLegendList();
    await reconnect();
    expect(sent()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: /retry|try again/i }));
    await waitFor(() => expect(streams).toHaveLength(2));
    connect(streams[1]);
    sayYes(streams[1], chat);
    await answerAll(streams[1], chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toContain(TYPED);
    expect(sent()).toEqual([expect.stringContaining(TYPED)]);
  });

  it("holds back an older draft as well, which the computer was never sent", async () => {
    const { sent, reconnect } = await mirrorDrafts([]);
    useComposerDraftStore
      .getState()
      .setSnapshot(ADDRESS, typed("from before"), null);
    recordComposerAuthoredEdit(ADDRESS);
    const { stream, chat } = await openOnText(VIEWS[0]);
    expect(box().textContent).toBe("from before");
    await reconnect();
    expect(sent()).toEqual([]);

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await reconnect();
    expect(sent()).toEqual([expect.stringContaining("from before")]);
  });

  it("is an edit of the draft the computer has, and leaves no other in its place", async () => {
    const { computer } = await mirrorDrafts([savedDraft()]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(
      computer.upserts.map(({ draftId, supersedes }) => [draftId, supersedes]),
    ).toEqual([[SAVED, null]]);
  });

  it("goes below what another device made of the draft meanwhile", async () => {
    const old = savedDraft();
    const { sent, computer, savedElsewhere, reconnect } = await mirrorDrafts([
      old,
    ]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    savedElsewhere(old, "written elsewhere");
    await reconnect();
    expect(sent()).toEqual([]);
    expect(box().textContent).toContain(TYPED);
    expect(box().textContent).not.toContain("written elsewhere");

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toMatch(/written elsewhere.*dates/);
    expect(sent()).toEqual([expect.stringMatching(/written elsewhere.*dates/)]);
    expect(computer.upserts[0].draftId).toBe(SAVED);
    expect(computer.upserts[0].supersedes).toBeNull();
  });

  it("gives way to what another device made of the draft, when it was undone", async () => {
    const old = savedDraft();
    const { sent, savedElsewhere, reconnect } = await mirrorDrafts([old]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    act(() => {
      editorOf(box()).commands.undo();
    });
    expect(box().textContent).toBe("listed");
    savedElsewhere(old, "written elsewhere");
    await reconnect();

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toBe("written elsewhere");
    expect(sent()).toEqual([]);
  });

  it.each([
    { made: "wrote it anew", now: "written anew" },
    { made: "erased it", now: "" },
  ])(
    "is what another window made of it that took it over: it $made",
    async ({ now }) => {
      const { sent } = await mirrorDrafts([savedDraft()]);
      const { stream, chat } = await openOnText(VIEWS[0]);
      typeInto(box(), TYPED);
      const userId = useAuthStore.getState().contextMetadata?.userId ?? "";
      const prefix = heldComposerDraftKeyPrefix(userId, ADDRESS);
      const held = storageKeys(window.localStorage).filter((key) =>
        key.startsWith(prefix),
      );
      expect(held).toHaveLength(1);
      window.localStorage.removeItem(held[0]);
      window.localStorage.setItem(
        `${prefix}another-window`,
        JSON.stringify({
          content: now === "" ? EMPTY_COMPOSER_DRAFT.content : typed(now),
          selection: null,
          from: typed("listed"),
          heldAt: Date.now(),
        }),
      );

      sayYes(stream, chat);
      await answerAll(stream, chat);
      await advanceLegendListTime(5_000);

      expect(box().textContent).toBe(now);
      expect(sent()).toHaveLength(1);
      expect(sent()[0]).not.toContain(TYPED);
    },
  );

  it("is kept with a message quoted meanwhile, which waits as well", async () => {
    const { sent, reconnect } = await mirrorDrafts([savedDraft()]);
    const { stream, chat } = await openOnText(VIEWS[0]);
    typeInto(box(), TYPED);
    act(() =>
      appendQuoteToDraft(ADDRESS, {
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "a quote" }] },
        ],
      }),
    );
    expect(box().textContent).toMatch(/dates.*a quote/);
    await reconnect();
    expect(sent()).toEqual([]);

    sayYes(stream, chat);
    await answerAll(stream, chat);
    await advanceLegendListTime(5_000);

    expect(box().textContent).toContain(TYPED);
    expect(box().textContent).toContain("a quote");
    expect(sent()).toEqual([expect.stringMatching(/dates.*a quote/)]);
  });
});

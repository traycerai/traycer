import "./chat-tile-evicted-send-stubs";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  answerHydrate,
  clickSend,
  draftOf,
  failHydrate,
  hydrates,
  mountOnThePool,
  openStream,
  pendingRows,
  putInComposer,
  resetEvictedSendFixture,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textInContent,
} from "./chat-tile-evicted-send-support";
import type { Mounted } from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  describe("a hydration that finishes after its batch was handed back", () => {
    let mounted: Mounted;

    async function parkNewerBatchBehindStaleHydration(): Promise<void> {
      mounted = await mountOnThePool(
        POOL_VIEWER_ACCESS,
        TEAM_CREATOR_CHAT_SOURCE,
      );
      putInComposer(FIRST_TEXT);
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      // The page going away hands the first batch back to the draft.
      act(() => {
        window.dispatchEvent(new Event("pagehide"));
      });
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(0);
      });
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(draftOf(FIRST_TEXT));
      putInComposer(SECOND_TEXT);
      clickSend();
      // The host client sends the newer request once the older one is done, so
      // its mutation, not its RPC, is what is pending now.
      await waitFor(() => {
        expect(mutationsWithStatus("pending")).toBe(2);
      });
      expect(pendingRows()).toHaveLength(1);
    }

    function mutationsWithStatus(
      status: "pending" | "success" | "error",
    ): number {
      return mounted.queryClient
        .getMutationCache()
        .getAll()
        .filter((mutation) => mutation.state.status === status).length;
    }

    async function newerHydrationCompletes(): Promise<void> {
      await answerHydrate(1);
      await waitFor(() => {
        expect(streams).toHaveLength(2);
      });
      openStream(
        streams[1],
        ADMITTED_SAVED_CREATOR_ACCESS,
        undefined,
        TEAM_ENVIRONMENT_OWNER_ID,
      );
      await waitFor(() => {
        expect(sendFramesOf(streams[1])).toHaveLength(1);
      });
      expect(textInContent(sendFramesOf(streams[1])[0].content)).toBe(
        SECOND_TEXT,
      );
      expect(sendFramesOf(streams[0])).toEqual([]);
    }

    it("does not release the newer batch when the old hydration succeeds, and the newer one still must complete", async () => {
      await parkNewerBatchBehindStaleHydration();

      await answerHydrate(0);
      await waitFor(() => {
        expect(mutationsWithStatus("success")).toBe(1);
      });
      await settleLegendList();

      expect(streams).toHaveLength(1);
      expect(pendingRows()).toHaveLength(1);
      expect(sendFramesOf(streams[0])).toEqual([]);

      await newerHydrationCompletes();
    });

    it("neither hands back the newer batch nor adds a warning when the old hydration fails, and the newer one still must complete", async () => {
      await parkNewerBatchBehindStaleHydration();
      const toastsBefore = toast.getToasts().length;

      await failHydrate(0);
      await waitFor(() => {
        expect(mutationsWithStatus("error")).toBe(1);
      });
      await settleLegendList();

      expect(pendingRows()).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toHaveLength(toastsBefore);
      expect(streams).toHaveLength(1);

      await newerHydrationCompletes();
    });
  });
});

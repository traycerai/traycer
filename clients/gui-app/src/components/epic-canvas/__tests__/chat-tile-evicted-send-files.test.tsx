import "./chat-tile-evicted-send-stubs";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { act, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { isValidElement } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import { composerDraftIsEmpty } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { deviceFile } from "@/lib/composer/__tests__/file-computer-fixtures";
import { withFileOnDevice } from "@/lib/composer/landing-image-store";
import { messageFiles } from "@/lib/composer/message-files";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  findFilesTestState,
  HOST_ID,
  MOCK_HOST_CLIENT,
  TEAM_ENVIRONMENT_OWNER_ID,
  hostDirectoryTestState,
} from "./chat-tile-evicted-send-mock-state";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  POOL_VIEWER_ACCESS,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  answerHydrate,
  clickSend,
  hydrates,
  mountOnThePool,
  openStream,
  pendingRows,
  resetEvictedSendFixture,
  retainedToasts,
  sendFramesOf,
  settleEvictedSendHostTier,
  streams,
  teardownEvictedSendFixture,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";

beforeAll(settleEvictedSendHostTier);

beforeEach(resetEvictedSendFixture);

afterEach(teardownEvictedSendFixture);

describe("a message sent to a chat the pool serves because its host dropped the records", () => {
  describe("when a parked message names a file", () => {
    const FILE_HASH = "b".repeat(64);

    function draftWithFile(text: string, hash: string): JsonContent {
      const base = textOnlyDraftOf(text);
      return {
        ...base,
        content: [
          ...(base.content ?? []),
          {
            type: "paragraph",
            content: [
              {
                type: "fileAttachment",
                attrs: {
                  id: "file-1",
                  hash,
                  fileName: "report.pdf",
                  mediaType: "application/pdf",
                  size: 4,
                  uploadState: null,
                },
              },
            ],
          },
        ],
      };
    }

    function retainedNoticeTexts(): string[] {
      return retainedToasts().map((entry) => {
        const title: unknown = "title" in entry ? entry.title : null;
        if (
          isValidElement<{ children: unknown }>(title) &&
          typeof title.props.children === "string"
        ) {
          return title.props.children;
        }
        throw new Error("expected retained draft notice content");
      });
    }

    function nonRetainedToastTitles(): unknown[] {
      const retained = new Set(retainedToasts());
      return toast
        .getToasts()
        .filter((entry) => !retained.has(entry))
        .map((entry) => ("title" in entry ? entry.title : null));
    }

    async function parkFirstWithFileAndSecond(): Promise<JsonContent> {
      const firstDraft = draftWithFile(FIRST_TEXT, FILE_HASH);
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, firstDraft, null);
      });
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null);
      });
      clickSend();
      await waitFor(() => {
        expect(pendingRows()).toHaveLength(2);
      });
      return firstDraft;
    }

    async function finishOnReturnedHost(): Promise<void> {
      findFilesTestState.answer = () =>
        Promise.reject(new Error("find files failed"));
      onTestFinished(() => {
        findFilesTestState.answer = null;
      });
      await answerHydrate(0);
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
        expect(toast.getToasts().length).toBeGreaterThan(0);
        expect(pendingRows().length).toBeLessThan(2);
      });
      await settleLegendList();
    }

    it("brings the chat back, gives its team's computer the file it lacks, and then sends once", async () => {
      installFreshIndexedDb();
      installHostDirectoryRows([
        sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" }),
      ]);
      hostDirectoryTestState.runningSandbox = "team";
      const file = await deviceFile("report.pdf");
      await withFileOnDevice(file.hash, file.bytes, () => Promise.resolve());
      const steps: string[] = [];
      let stored = false;
      const computer = vi
        .spyOn(MOCK_HOST_CLIENT, "requestWithOptions")
        .mockImplementation((method) => {
          if (method.startsWith("drafts.")) steps.push(method);
          if (method === "drafts.putBlob") {
            stored = true;
            return Promise.resolve({ ok: true });
          }
          return method === "drafts.findFiles"
            ? Promise.resolve({
                missing: stored ? [] : [file.hash],
                unread: [],
              })
            : new Promise(() => {});
        });
      onTestFinished(() => {
        computer.mockRestore();
        resetHostDirectoryRows();
      });
      await mountOnThePool(POOL_VIEWER_ACCESS, TEAM_CREATOR_CHAT_SOURCE);
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(
            CHAT_ADDRESS,
            draftWithFile(FIRST_TEXT, file.hash),
            null,
          );
      });
      clickSend();
      await waitFor(() => {
        expect(hydrates).toHaveLength(1);
      });
      await settleLegendList();
      expect(steps).toEqual([]);

      await answerHydrate(0);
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
        expect(streams.flatMap(sendFramesOf)).toHaveLength(1);
      });
      await settleLegendList();

      expect(steps).toEqual([
        "drafts.findFiles",
        "drafts.putBlob",
        "drafts.findFiles",
      ]);
      const sent = streams.flatMap(sendFramesOf);
      expect(sent).toEqual(sendFramesOf(streams[1]));
      expect(sent).toHaveLength(1);
      expect(messageFiles(sent[0].content).map(({ hash }) => hash)).toEqual([
        file.hash,
      ]);
      expect(hydrates).toHaveLength(1);
      expect(composerDraftIsEmpty(CHAT_ADDRESS)).toBe(true);
      expect(toast.getToasts()).toEqual([]);
    });

    it("returns both parked messages with one file toast when the first cannot supply its file", async () => {
      const firstDraft = await parkFirstWithFileAndSecond();

      await finishOnReturnedHost();

      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(pendingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(firstDraft);
      expect(nonRetainedToastTitles()).toEqual([
        "Couldn't send the attached files.",
      ]);
      const notices = retainedNoticeTexts();
      expect(notices).toHaveLength(1);
      expect(notices.at(0)).toContain(SECOND_TEXT);
    });

    it("puts the file reason on the first message's notice when a newer draft holds the box", async () => {
      await parkFirstWithFileAndSecond();
      const newer = textOnlyDraftOf("a newer draft");
      act(() => {
        useComposerDraftStore
          .getState()
          .replaceDraft(CHAT_ADDRESS, newer, null);
      });

      await finishOnReturnedHost();

      expect(streams.flatMap(sendFramesOf)).toEqual([]);
      expect(pendingRows()).toHaveLength(0);
      expect(
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)]
          ?.content,
      ).toEqual(newer);
      expect(nonRetainedToastTitles()).toEqual([]);
      const notices = retainedNoticeTexts();
      expect(notices).toHaveLength(2);
      expect(notices.at(0)).toContain(FIRST_TEXT);
      expect(notices.at(0)).toContain("Couldn't send the attached files.");
      expect(notices.at(1)).toContain(SECOND_TEXT);
    });
  });
});

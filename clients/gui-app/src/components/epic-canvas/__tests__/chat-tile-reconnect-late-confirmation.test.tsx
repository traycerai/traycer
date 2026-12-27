import "./chat-tile-evicted-send-stubs";
import { hostWithdrawal } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";

import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  asSnapshotMessage,
  installDeliveryFixture,
} from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  SECOND_TEXT,
  textOnlyDraftOf,
  FIRST_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  mountOnItsHost,
  openStream,
  pendingRows,
  putInComposer,
  sendFramesOf,
  snapshotMessages,
  streams,
  textInContent,
} from "./chat-tile-evicted-send-support";
import { TEAM_ENVIRONMENT_OWNER_ID } from "./chat-tile-evicted-send-mock-state";

installDeliveryFixture();
it.each(["original", "edited", "removed", "parked above"] as const)(
  "reconciles the %s prompt above newer text on late confirmation",
  async (variant) => {
    await mountOnItsHost(
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_CREATOR_CHAT_SOURCE,
    );
    const stream = streams[0];
    putInComposer(FIRST_TEXT);
    vi.useFakeTimers();
    fireEvent.keyDown(screen.getByTestId("composer-editor"), {
      key: "Enter",
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const [frame] = sendFramesOf(stream);
    expect(hostWithdrawal(frame)?.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    act(() => {
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    if (variant === "parked above") {
      putInComposer("waiting");
      fireEvent.keyDown(screen.getByTestId("composer-editor"), {
        key: "Enter",
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText("Sends when reconnected")).toBeTruthy();
    }
    act(() => {
      useComposerDraftStore
        .getState()
        .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(SECOND_TEXT), null);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(21_000);
    });
    const row = screen
      .getByText(FIRST_TEXT)
      .closest<HTMLElement>("[data-row-key]");
    if (!row) throw new Error("expected original row");
    await act(async () => {
      fireEvent.click(
        within(row).getByRole("button", {
          name: variant === "removed" ? "Remove" : "Edit",
        }),
      );
      expect(hostWithdrawal(frame)?.aborted).toBe(true);
      await vi.waitFor(() =>
        expect(screen.queryByRole("button", { name: "Send again" })).toBeNull(),
      );
    });
    const draft = () =>
      useComposerDraftStore
        .getState()
        .drafts[chatDraftKey(CHAT_ADDRESS)]?.content.content?.map(textInContent)
        .join("\n")
        .trimEnd();
    expect(draft()).toBe(
      variant === "removed" ? SECOND_TEXT : FIRST_TEXT + "\n\n" + SECOND_TEXT,
    );
    if (variant === "edited") {
      const row =
        useComposerDraftStore.getState().drafts[chatDraftKey(CHAT_ADDRESS)];
      if (!row) throw new Error("expected the recovered draft");
      act(() =>
        useComposerDraftStore.getState().setSnapshot(
          CHAT_ADDRESS,
          {
            type: "doc",
            content: [
              ...(textOnlyDraftOf("new version").content ?? []),
              ...(row.content.content?.slice(1) ?? []),
            ],
          },
          null,
        ),
      );
    }
    if (variant === "parked above") {
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      expect(draft()).toBe("waiting\n\n\n" + FIRST_TEXT + "\n\n" + SECOND_TEXT);
    }
    snapshotMessages.push(asSnapshotMessage(frame));
    openStream(
      stream,
      ADMITTED_SAVED_CREATOR_ACCESS,
      undefined,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
    const prefix = {
      edited: "new version\n\n",
      "parked above": "waiting\n\n\n",
      removed: "",
      original: "",
    };
    expect(draft()).toBe(prefix[variant] + SECOND_TEXT);
    expect(sendFramesOf(stream)).toHaveLength(1);
    expect(pendingRows()).toHaveLength(0);
  },
);

import * as connectivity from "@/lib/host/session-connectivity";
import {
  EPIC_ID,
  HOST_ID,
  chatDraftPlainText,
  chatHarness,
  harness,
  closeComputerStream,
  installChatTileSuiteHooks,
  openChatOnComputer,
  poolWindowedSnapshot,
} from "./chat-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { laneTask } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { moveComputer } from "./computer-move-fixture";

describe("The open chat while its computer moves", () => {
  installChatTileSuiteHooks();

  it("expires the reconnect hold a minute after the last move answer", async () => {
    const { content } = await openChatOnComputer(
      true,
      "local",
      true,
      "owner-1",
    );
    const finish = moveComputer(HOST_ID, "owner-1", "personal");
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );
    await advanceLegendListTime(15_000);
    finish();
    await advanceLegendListTime(44_999);
    expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
    await advanceLegendListTime(1);
    expect(
      screen.getByTestId("composer-editor").closest("[inert]"),
    ).not.toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
      "disabled",
      true,
    );
    const retry = screen.getByRole("button", { name: "Retry" });
    expect(retry.closest("[inert]")).toBeNull();
    const oldStream = chatHarness.callbacks();
    fireEvent.click(retry);
    expect(chatHarness.callbacks()).not.toBe(oldStream);
    act(() => harness.lanes().serve(laneTask({ title: "Task available" })));
    await content("After Retry", true);
    expect(screen.getByText("After Retry")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
      "disabled",
      false,
    );
    expect(chatDraftPlainText()).toBe("kept words");
  });

  it("retries the computer when a cloud copy is waiting at the return deadline", async () => {
    const { authority } = await openChatOnComputer(
      true,
      "local",
      true,
      "owner-1",
    );
    const finish = moveComputer(HOST_ID, "owner-1", "personal");
    act(() => {
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null);
      authority.stopComputer(HOST_ID, "snapshot");
      authority.advance(90_000);
    });
    await advanceLegendListTime(0);
    expect(chatHarness.streamCreations()).toBe(2);
    const cloud = chatHarness.callbacks();
    finish();
    await advanceLegendListTime(60000);
    const redial = vi.spyOn(connectivity, "redialHostForRetry");
    try {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(redial).toHaveBeenCalledWith(HOST_ID);
      expect(chatHarness.callbacks()).toBe(cloud);
    } finally {
      redial.mockRestore();
    }
  });

  it.each(["team", "personal"] as const)(
    "keeps the transcript and draft through a move to %s",
    async (destination) => {
      const { authority } = await openChatOnComputer(
        true,
        "local",
        true,
        "owner-1",
      );
      const editor = screen.getByTestId("composer-editor");
      const message = screen.getByText("Computer copy");
      const transcript = screen.getByTestId("chat-messages-scroll");
      setLegendListScrollContainerScrollHeightOverride(36_000);
      transcript.scrollTop = 1000;
      fireEvent.scroll(transcript);
      fireEvent.wheel(transcript, { deltaY: -80 });
      transcript.scrollTop = 900;
      fireEvent.scroll(transcript);
      await settleLegendList();
      expect(transcript.dataset.scrollMode).toBe("free-scrolling");
      const offset = transcript.scrollTop;
      expect(offset).toBeGreaterThan(0);
      const finish = moveComputer(HOST_ID, "owner-1", destination);
      const owner = chatHarness.callbacks();
      act(() => {
        owner.onConnectionStatus("reconnecting", null, null, null);
        authority.stopComputer(HOST_ID, "snapshot");
      });
      await advanceLegendListTime(3001);
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      act(() => {
        authority.advance(90_000);
      });
      await advanceLegendListTime(10001);
      expect(screen.queryByTestId("chat-composer-offline")).toBeNull();
      expect(screen.queryByText(/this agent can't be loaded/)).toBeNull();
      expect(screen.getByText("Computer copy")).toBe(message);
      expect(screen.getByTestId("chat-messages-scroll")).toBe(transcript);
      expect(transcript.scrollTop).toBe(offset);
      expect(transcript.dataset.scrollMode).toBe("free-scrolling");
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.closest("[inert]")).not.toBeNull();
      fireEvent.keyDown(editor, { key: "Enter" });
      expect(chatHarness.sent).toHaveLength(0);
      expect(chatDraftPlainText()).toBe("kept words");
      act(() => {
        authority.connectComputer(HOST_ID);
        authority.finishReturnDamping();
      });
      finish();
      await advanceLegendListTime(2000);
      expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
      expect(screen.queryByTestId("chat-composer-offline")).toBeNull();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.closest("[inert]")).not.toBeNull();
      fireEvent.keyDown(editor, { key: "Enter" });
      expect(chatHarness.sent).toHaveLength(0);
      expect(chatDraftPlainText()).toBe("kept words");
      expect(
        screen.getByRole("button", { name: "Send" }).hasAttribute("disabled"),
      ).toBe(true);
      if (destination === "team") {
        act(() => {
          closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
          const task = __getOpenEpicRegistryForTests().get(EPIC_ID);
          if (!task) throw new Error("Task did not open");
          task.store.setState({
            permissionRole: null,
            confirmedPermissionRole: null,
            accessLost: true,
          });
        });
        await advanceLegendListTime(0);
        const refusal = "You don't have access to this task.";
        expect(screen.getByText(refusal)).toBeTruthy();
        const back = moveComputer(HOST_ID, "owner-1", "personal");
        back();
        await advanceLegendListTime(2000);
        expect(screen.queryByText(refusal)).toBeNull();
        expect(screen.queryByTestId("chat-composer-reconnecting")).toBeNull();
        expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
        return;
      }
      act(() => {
        owner.onConnectionStatus("open", null, null, null);
        owner.onWindowedSnapshot(
          poolWindowedSnapshot({
            ownerUserId: "owner-1",
            messageText: "Back online",
            canAct: true,
          }),
        );
      });
      await settleLegendList();
      expect(screen.getByText("Back online")).toBeTruthy();
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(editor.closest("[inert]")).toBeNull();
      expect(chatDraftPlainText()).toBe("kept words");
    },
  );
});

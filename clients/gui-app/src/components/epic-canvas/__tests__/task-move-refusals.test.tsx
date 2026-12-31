import {
  expectRefusal,
  expectTaskTab,
  openTaskTab,
  publishPersonalHost,
  rejectStatus,
  useCoordinatorEpoch,
  waitForStatusRequest,
} from "./task-move-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  HOST_ID,
  chatHarness,
  closeComputerStream,
  harness,
  installChatTileSuiteHooks,
  openChatOnComputer,
} from "./chat-tile-test-support";
import {
  advanceLegendListTime,
  setLegendListComposerDockHeight,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { moveComputer } from "./computer-move-fixture";

describe("A task and its chat refused or silent during a move", () => {
  installChatTileSuiteHooks();
  it("leaves a sibling pane available when a reconnecting chat closes", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    const finish = moveComputer(HOST_ID, "owner-1", "personal");
    act(() =>
      chatHarness
        .callbacks()
        .onConnectionStatus("reconnecting", null, null, null),
    );
    finish();
    await advanceLegendListTime(1);
    const sibling = screen.getByRole("button", { name: "Close chat" });
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(sibling.closest("[inert]")).toBeNull();
    fireEvent.click(sibling);
    expect(screen.getByTestId("side").textContent).toBe("Files");
    expect(sibling.closest("[inert]")).toBeNull();
  });

  it.each(["open", "refused"])(
    "asks a silent task again when Retry is pressed from %s",
    async (start) => {
      setLegendListComposerDockHeight(96);
      const { content } = await openChatOnComputer(
        false,
        "local",
        true,
        "owner-1",
      );
      if (start === "refused") {
        await waitForStatusRequest(moveComputer(HOST_ID, "owner-1", "team"));
        act(() => {
          closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
          rejectStatus("FORBIDDEN");
        });
        await advanceLegendListTime(0);
      }
      const serve = vi
        .spyOn(harness.lanes(), "serve")
        .mockImplementationOnce(() => undefined);
      moveComputer(HOST_ID, "owner-1", "personal")();
      await advanceLegendListTime(60000);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await advanceLegendListTime(1);
      expect(serve).toHaveBeenCalledTimes(2);
      if (start === "refused") await content("Recovered by Retry", true);
      expect(screen.getByTestId("composer-editor").textContent).toContain(
        "kept words",
      );
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
        "disabled",
        false,
      );
    },
  );

  it("waits through a restart but accepts a refusal on an admitted stream", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    const lane = harness.lanes().statusCallbacks();
    const finish = moveComputer(HOST_ID, "owner-1", "team");
    act(() => lane.onConnectionStatus("reconnecting", null, null, null));
    act(() => rejectStatus("UNAUTHORIZED"));
    await advanceLegendListTime(0);
    await waitForStatusRequest(finish);
    expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
    expect(screen.getByText("Computer copy")).toBeTruthy();
    act(() =>
      harness
        .lanes()
        .statusCallbacks()
        .onConnectionStatus("open", null, null, null),
    );
    act(() => rejectStatus("UNAUTHORIZED"));
    await advanceLegendListTime(0);
    expectRefusal();
  });

  it("accepts a chat refusal after this computer admitted the stream", async () => {
    await openChatOnComputer(false, "local", true, "owner-1");
    const finish = moveComputer(HOST_ID, "owner-1", "team");
    await waitForStatusRequest(finish);
    act(() => closeComputerStream(chatHarness.callbacks(), "UNAUTHORIZED"));
    await advanceLegendListTime(0);
    expectRefusal();
  });
  it("keeps the draft through a silent return and the next move back", async () => {
    setLegendListComposerDockHeight(96);
    const { content } = await openChatOnComputer(
      false,
      "local",
      true,
      "owner-1",
    );
    const finish = moveComputer(HOST_ID, "owner-1", "team");
    await waitForStatusRequest(finish);
    act(() => {
      closeComputerStream(chatHarness.callbacks(), "EPIC_ACCESS_DENIED");
      rejectStatus("FORBIDDEN");
    });
    await advanceLegendListTime(0);
    expectRefusal();
    const serve = vi
      .spyOn(harness.lanes(), "serve")
      .mockImplementationOnce(() => undefined);
    const stalled = moveComputer(HOST_ID, "owner-1", "personal");
    const editor = screen.getByTestId("composer-editor");
    stalled();
    await advanceLegendListTime(60000);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const again = moveComputer(HOST_ID, "owner-1", "personal");
    await advanceLegendListTime(6628);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    expect(editor.textContent).toContain("kept words");
    again();
    await advanceLegendListTime(1);
    expect(serve).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("composer-editor")).toBe(editor);
    await content("After timeout", true);
    expect(screen.getByText("After timeout")).toBeTruthy();
    expect(screen.queryByText("Moving to Personal…")).toBeNull();
  });
  it.each(
    ["chat", "status"].flatMap((first) =>
      ["before", "between", "after"].map((done) => ({ first, done })),
    ),
  )(
    "answers once with $first first and Done $done the refusals",
    async ({ first, done }) => {
      setLegendListComposerDockHeight(96);
      const { content } = await openChatOnComputer(
        false,
        "local",
        true,
        "owner-1",
      );
      openTaskTab();
      expectTaskTab();
      const close = chatHarness.callbacks();
      const finish = moveComputer(HOST_ID, "owner-1", "team");
      act(() => close.onConnectionStatus("reconnecting", null, null, null));
      if (done === "before") await waitForStatusRequest(finish);
      expect(screen.getByText("Moving to Orchard…")).toBeTruthy();
      expect(screen.getByText("Computer copy")).toBeTruthy();
      expect(screen.getByTestId("side").textContent).toBe("Files");
      const chat = () => closeComputerStream(close, "EPIC_ACCESS_DENIED");
      const status = () => rejectStatus("FORBIDDEN");
      act(first === "chat" ? chat : status);
      await advanceLegendListTime(0);
      expectTaskTab();
      expectRefusal();
      const before = harness.lanes().statusCallbacks();
      if (done === "between") finish();
      await advanceLegendListTime(124);
      act(first === "chat" ? status : chat);
      await advanceLegendListTime(0);
      expectTaskTab();
      expectRefusal();
      if (done === "after") finish();
      await advanceLegendListTime(done === "between" ? 0 : 15000);
      expect(harness.lanes().statusCallbacks()).toBe(before);
      expectTaskTab();
      expectRefusal();

      const originalStatus = harness.lanes().statusCallbacks();
      const originalChatCount = chatHarness.streamCreations();
      const serve = vi.spyOn(harness.lanes(), "serve");
      const back = moveComputer(HOST_ID, "owner-1", "personal");
      await advanceLegendListTime(0);
      const editor = screen.getByTestId("composer-editor");
      const loading = () => {
        expectTaskTab();
        expect(screen.getByTestId("side").textContent).toBe("Files");
        expect(screen.getByText("Loading conversation…")).toBeTruthy();
        expect(screen.queryByText("Computer copy")).toBeNull();
        expect(screen.getByText("Moving to Personal…")).toBeTruthy();
        expect(screen.getByTestId("composer-editor")).toBe(editor);
        expect(editor.textContent).toContain("kept words");
        expect(screen.getByRole("button", { name: "Send" })).toHaveProperty(
          "disabled",
          true,
        );
        expect(document.body.textContent).not.toMatch(
          /Start the conversation|access to this task|Retry|private-id|Loading panel|Loading pane/,
        );
      };
      loading();
      await advanceLegendListTime(5090);
      // The host restart reinstalls the observer on the still-refused handle.
      publishPersonalHost();
      act(() =>
        useCoordinatorEpoch.setState(({ epoch }) => ({ epoch: epoch + 1 })),
      );
      await advanceLegendListTime(1);
      loading();
      await advanceLegendListTime(10000);
      loading();
      expect(harness.lanes().statusCallbacks()).toBe(originalStatus);
      expect(chatHarness.streamCreations()).toBe(originalChatCount);
      back();
      loading();
      await advanceLegendListTime(1);
      expect(harness.lanes().statusCallbacks()).not.toBe(originalStatus);
      expect(serve).toHaveBeenCalledTimes(1);
      loading();
      expect(chatHarness.streamCreations()).toBe(originalChatCount + 1);
      await advanceLegendListTime(649);
      loading();
      await advanceLegendListTime(1);

      await content("Returned message", true);
      expectTaskTab();
      expect(serve).toHaveBeenCalledTimes(1);
      expect(chatHarness.streamCreations()).toBe(originalChatCount + 1);
      expect(screen.getByText("Returned message")).toBeTruthy();
      expect(screen.queryByText("Loading conversation…")).toBeNull();
      expect(screen.getByTestId("side").textContent).toBe("Files");
      expect(screen.getByTestId("composer-editor")).toBe(editor);
      expect(screen.queryByText("Moving to Personal…")).toBeNull();
    },
  );
});

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useTabPresented } from "@/components/epic-canvas/mobile/use-tab-presented";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  sendingBeginInput,
  textDocument,
} from "@/stores/home/__tests__/sending-draft-fixture";
import {
  PendingTask,
  clearTaskReservations,
  taskReservationsSnapshot,
} from "@/stores/home/pending-task";
import { useTabsStore } from "@/stores/tabs/store";

describe("useTabPresented", () => {
  afterEach(() => {
    clearTaskReservations();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  function focusDraft(draftId: string): void {
    useTabsStore.setState((state) => ({
      ...state,
      items: [
        {
          kind: "tab",
          id: `tab:draft:${draftId}`,
          ref: { kind: "draft", id: draftId },
        },
      ],
      activeItemId: `tab:draft:${draftId}`,
      stripOrder: [{ kind: "draft", id: draftId }],
    }));
  }

  it("is true for the reserved tab of the focused draft whose Send is pending, and for no other tab", () => {
    focusDraft("sending-draft");
    const pending = new PendingTask("sending-draft", () => undefined);
    expect(pending.begin(sendingBeginInput(textDocument("hello")))).toBe(true);
    const reservation = taskReservationsSnapshot().get("sending-draft");
    if (reservation === undefined) throw new Error("expected a reservation");

    const reserved = renderHook(() => useTabPresented(reservation.tabId));
    const other = renderHook(() => useTabPresented("another-tab"));

    expect(reserved.result.current).toBe(true);
    expect(other.result.current).toBe(false);
  });
});

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OfferToastContent } from "@/components/layout/bridges/offer-toast-content";
import { OffersBehindSettingsBridge } from "@/components/layout/bridges/offers-behind-settings-bridge";
import type { SettingsPresence } from "@/hooks/settings/use-settings-presence";
import { MOVE_INVITATION_TOAST_ID } from "@/lib/toast/onboarding-reminder-toast";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import { useTabsStore } from "@/stores/tabs/store";

const settings = vi.hoisted(() => ({
  presence: "closed" as SettingsPresence,
}));
vi.mock("@/hooks/settings/use-settings-presence", () => ({
  useSettingsPresence: () => settings.presence,
}));

afterEach(() => {
  cleanup();
  settings.presence = "closed";
  useMoveSheetStore.getState().closeSheet();
  useTabsStore.setState(useTabsStore.getInitialState());
});

function tree(bridged: boolean) {
  return (
    <>
      {bridged ? <OffersBehindSettingsBridge /> : null}
      <OfferToastContent
        toastId="offer"
        eyebrow={null}
        title="Import sessions"
        description="From other coding agents."
        actionLabel="Import work…"
        onAction={() => undefined}
        onLater={null}
      />
    </>
  );
}

function offerIsBehind(): boolean {
  return (
    screen.getByText("Import sessions").closest("[data-offer-behind=true]") !==
    null
  );
}

describe("OffersBehindSettingsBridge", () => {
  it("puts an offer behind Settings only while Settings is on screen", () => {
    const { rerender } = render(tree(true));
    expect(offerIsBehind()).toBe(false);

    settings.presence = "shown";
    rerender(tree(true));
    expect(offerIsBehind()).toBe(true);

    settings.presence = "behind";
    rerender(tree(true));
    expect(offerIsBehind()).toBe(false);
  });

  it("keeps an offer behind Settings in the unfocused half of a split", () => {
    // The route names the focused half, so Settings reads as a tab behind.
    settings.presence = "behind";
    useTabsStore.setState({
      items: [
        {
          kind: "split",
          id: "split",
          left: { kind: "tab", ref: { kind: "history", id: "history" } },
          right: { kind: "tab", ref: { kind: "settings", id: "settings" } },
          focusedSide: "left",
          routeBackingSide: "left",
          leftRatio: 0.5,
        },
      ],
      activeItemId: "split",
    });
    render(tree(true));
    expect(offerIsBehind()).toBe(true);
  });

  it("brings the offer back when the app's routes leave with Settings open", () => {
    settings.presence = "shown";
    const { rerender } = render(tree(true));
    expect(offerIsBehind()).toBe(true);

    rerender(tree(false));
    expect(offerIsBehind()).toBe(false);
  });

  it("hides a standing import, not the invitation, while the move sheet is open", () => {
    render(
      <>
        {tree(true)}
        <OfferToastContent
          toastId={MOVE_INVITATION_TOAST_ID}
          eyebrow={null}
          title="Move this computer"
          description="To Personal."
          actionLabel="Move to Personal"
          onAction={() => undefined}
          onLater={null}
        />
      </>,
    );
    expect(offerIsBehind()).toBe(false);

    act(() => {
      useMoveSheetStore
        .getState()
        .openSheet({ hostId: "local-host", hostName: "This computer" });
    });
    expect(offerIsBehind()).toBe(true);
    expect(
      screen
        .getByText("Move this computer")
        .closest("[data-offer-behind=true]"),
    ).toBeNull();

    act(() => {
      useMoveSheetStore.getState().closeSheet();
    });
    expect(offerIsBehind()).toBe(false);
  });
});

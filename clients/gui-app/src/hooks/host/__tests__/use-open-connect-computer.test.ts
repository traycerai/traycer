import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { useOpenConnectComputer } from "@/hooks/host/use-open-connect-computer";
import { setWebApp } from "@/lib/mobile-app";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import { useAddHostDialogStore } from "@/stores/settings/add-host-dialog-store";

const openSettings = vi.hoisted(() => vi.fn());
vi.mock("@/lib/host", () => ({ useHostBinding: () => null }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
}));

describe("useOpenConnectComputer and the tour", () => {
  afterEach(() => {
    setWebApp(false);
    useOnboardingTourOpenStore.getState().setOpen(false);
    useAddHostDialogStore.getState().closeDialog();
    openSettings.mockClear();
  });

  it.each([
    ["on the website", true, 0],
    ["in the apps", false, 1],
  ])("over the tour %s", (_name, web, settingsOpens) => {
    setWebApp(web);
    useOnboardingTourOpenStore.getState().setOpen(true);
    const { result } = renderHook(() => useOpenConnectComputer());

    result.current();

    expect(useAddHostDialogStore.getState().open).toBe(true);
    expect(openSettings).toHaveBeenCalledTimes(settingsOpens);
  });
});

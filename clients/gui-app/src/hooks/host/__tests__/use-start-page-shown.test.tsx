import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useStartPageShown } from "@/hooks/host/use-start-page-shown";
import { createAppRouter } from "@/router";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

function shownAt(route: string): boolean {
  const router = createAppRouter(route, null);
  return renderHook(() => useStartPageShown(router)).result.current;
}

describe("useStartPageShown", () => {
  beforeEach(() => {
    useOnboardingStore.getState().complete();
  });

  afterEach(() => {
    cleanup();
    useOnboardingStore.getState().reset();
  });

  it("is true on the root and on a landing draft", () => {
    expect(shownAt("/")).toBe(true);
    expect(shownAt("/draft/draft-1")).toBe(true);
  });

  it("is false on an epic and on Settings", () => {
    expect(shownAt("/epics/epic-1")).toBe(false);
    expect(shownAt("/settings/general")).toBe(false);
  });

  it("is false while onboarding is not completed", () => {
    useOnboardingStore.getState().reset();

    expect(shownAt("/")).toBe(false);
  });
});

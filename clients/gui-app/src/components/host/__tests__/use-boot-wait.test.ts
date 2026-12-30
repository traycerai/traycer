import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resetBootWaitForTests,
  useBootWaitElapsedMs,
} from "@/components/host/use-boot-wait";
import { setWebApp } from "@/lib/mobile-app";

describe("useBootWaitElapsedMs: the first boot surface", () => {
  afterEach(() => {
    setWebApp(false);
    resetBootWaitForTests();
    vi.restoreAllMocks();
  });

  it.each([
    ["continues the wait the page began, on the website", true, 5_000],
    ["starts the wait, in an installed app", false, 0],
  ])("%s", (_name, web, elapsed) => {
    resetBootWaitForTests();
    setWebApp(web);
    vi.spyOn(performance, "now").mockReturnValue(5_000);

    const { result } = renderHook(() => useBootWaitElapsedMs());

    expect(result.current).toBe(elapsed);
  });
});

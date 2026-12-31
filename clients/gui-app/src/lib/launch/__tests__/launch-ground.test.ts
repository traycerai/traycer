import { afterEach, describe, expect, it, vi } from "vitest";
import { installLaunchGroundMemory } from "@/lib/launch/launch-ground";

const root = document.documentElement;

afterEach(() => {
  vi.restoreAllMocks();
  root.removeAttribute("style");
  localStorage.clear();
});

describe("the launch cover's saved colours", () => {
  it("saves the theme's background and text colours", () => {
    root.style.setProperty("--background", "#f6f9f8");
    root.style.setProperty("--foreground", "white");

    installLaunchGroundMemory();

    expect(localStorage.getItem("traycer-launch-ground")).toBe(
      JSON.stringify(["#f6f9f8", "rgb(255, 255, 255)"]),
    );
  });

  it("lets the app start when storage is full", () => {
    root.style.setProperty("--background", "#f6f9f8");
    root.style.setProperty("--foreground", "white");
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("full", "QuotaExceededError");
      });

    expect(installLaunchGroundMemory).not.toThrow();
    expect(setItem).toHaveBeenCalledOnce();
  });
});

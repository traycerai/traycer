import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInstalledAppTileForm } from "@/hooks/ui/use-installed-app-level2-form";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  installShellForm,
  SHELL_WIDTH_TWO_TILES,
  type ShellFormHarness,
} from "../../../../__tests__/mobile-level2-form-harness";

let shell: ShellFormHarness;

function Probe() {
  return <output>{JSON.stringify(useInstalledAppTileForm(2))}</output>;
}

function watchMeasuring() {
  const root = document.getElementById("root");
  if (root === null) throw new Error("no shell");
  return vi.spyOn(root, "getBoundingClientRect");
}

beforeEach(() => {
  shell = installShellForm(SHELL_WIDTH_TWO_TILES);
});

afterEach(() => {
  cleanup();
  shell.dispose();
});

describe("useInstalledAppTileForm", () => {
  it("answers nothing off the installed app, without measuring the window", () => {
    setPhoneLayoutOnly(false);
    const measured = watchMeasuring();
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toBe("null");
    expect(measured).not.toHaveBeenCalled();
  });

  it("answers from the shell's width in the installed app", () => {
    render(<Probe />);
    expect(screen.getByRole("status").textContent).toContain('"tiles":2');
  });
});

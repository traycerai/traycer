import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPlatformMock } from "@/__tests__/create-platform-mock";
import { ChordCaptureInput } from "@/components/settings/controls/chord-capture-input";
import { setWebApp } from "@/lib/mobile-app";
import type { ActionId } from "@/lib/keybindings/actions";

const platformMock = vi.hoisted(() => ({ mac: true }));
vi.mock("@/lib/keybindings/platform", () => createPlatformMock(platformMock));
vi.mock("@/hooks/runner/use-summon-hotkey", () => ({
  useSummonHotkey: () => ({ status: null }),
}));

describe("ChordCaptureInput with a Command chord on a Mac", () => {
  afterEach(() => {
    cleanup();
    setWebApp(false);
  });

  function captureCommandChord(actionId: ActionId) {
    const onChange = vi.fn();
    render(
      <ChordCaptureInput
        actionId={actionId}
        value={null}
        onChange={onChange}
        onClear={() => undefined}
        describedBy={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: `Rebind ${actionId}` }));
    fireEvent.keyDown(window, {
      code: "KeyZ",
      key: "z",
      metaKey: true,
      altKey: true,
    });
    return onChange;
  }

  it("accepts it on the website for an action whose Control default only avoids the browser", () => {
    setWebApp(true);

    expect(captureCommandChord("epic.new")).toHaveBeenCalledWith("mod+alt+z");
  });

  it("still refuses it for dictation, which needs the key's release", () => {
    setWebApp(true);

    expect(
      captureCommandChord("composer.dictation.toggle"),
    ).not.toHaveBeenCalled();
  });
});

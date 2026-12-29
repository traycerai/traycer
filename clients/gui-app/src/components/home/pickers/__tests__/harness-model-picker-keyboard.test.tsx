import { createPlatformMock } from "@/__tests__/create-platform-mock";
import { useRef } from "react";
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/index";
import { buildHarnessModelRows } from "@/components/home/data/harness-model-search";
import {
  Slider,
  SliderRange,
  SliderThumb,
  SliderTrack,
} from "@/components/ui/slider";
import type { VirtuosoHandle } from "react-virtuoso";
import { handleHarnessModelPickerKeyDown } from "../harness-model-picker-keyboard";

vi.mock("@/lib/keybindings/platform", () => createPlatformMock({ mac: true }));

const model = guiAgentModelOptionSchema.parse({
  harnessId: "codex",
  slug: "gpt-test",
  label: "GPT Test",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: null,
  supportedReasoningEfforts: [],
  metadata: {},
});
const harness = guiHarnessOptionSchema.parse({
  id: "codex",
  label: "Codex",
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: [],
});
const row = buildHarnessModelRows(harness, [model])[0];
const activeRow = row;
const secondModel = guiAgentModelOptionSchema.parse({
  ...model,
  slug: "second-model",
  label: "Second Model",
});
const visibleRows = buildHarnessModelRows(harness, [model, secondModel]);

describe("handleHarnessModelPickerKeyDown", () => {
  it("selects model rows on Enter but keeps Thinking effort keys out of model navigation", () => {
    const onClose = vi.fn();
    const onSelectRow = vi.fn();
    const onActiveRowId = vi.fn();
    function Picker() {
      const listRef = useRef<VirtuosoHandle | null>(null);
      return (
        <div
          role="toolbar"
          aria-label="Model picker"
          tabIndex={0}
          onKeyDown={(event) =>
            handleHarnessModelPickerKeyDown(event, {
              visibleRows,
              effectiveActiveRowId: activeRow.id,
              activeRow,
              trimmedQuery: "",
              listRef,
              onActiveRowId,
              onSelectRow,
              onQueryChange: () => undefined,
              onClose,
            })
          }
        >
          <input aria-label="Search models" />
          <button aria-label="Model row" aria-selected="true" role="option" />
          <button
            aria-label="Second model row"
            aria-selected="false"
            role="option"
          />
          <button aria-label="Sign in" />
          <div role="menuitem" tabIndex={0}>
            Account menu item
          </div>
          <Slider value={[1]} max={3} step={1} aria-label="Thinking effort">
            <SliderTrack>
              <SliderRange />
            </SliderTrack>
            <SliderThumb aria-label="Thinking effort" />
          </Slider>
        </div>
      );
    }
    const view = render(<Picker />);

    fireEvent.keyDown(view.getByLabelText("Search models"), { key: "Enter" });
    expect(onSelectRow).toHaveBeenLastCalledWith(row);

    fireEvent.keyDown(view.getByLabelText("Model row"), { key: "Enter" });
    expect(onSelectRow).toHaveBeenLastCalledWith(row);
    expect(onSelectRow).toHaveBeenCalledTimes(2);

    const buttonEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    view.getByLabelText("Sign in").dispatchEvent(buttonEvent);
    expect(buttonEvent.defaultPrevented).toBe(false);
    expect(onSelectRow).toHaveBeenCalledTimes(2);

    const menuEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    view.getByRole("menuitem").dispatchEvent(menuEvent);
    expect(menuEvent.defaultPrevented).toBe(false);
    expect(onSelectRow).toHaveBeenCalledTimes(2);
    expect(onActiveRowId).not.toHaveBeenCalled();
    const slider = view.getByRole("slider", { name: "Thinking effort" });

    for (const key of ["ArrowDown", "ArrowUp", "Home", "End", "Enter"]) {
      fireEvent.keyDown(slider, { key });
    }

    expect(onActiveRowId).not.toHaveBeenCalled();
    fireEvent.keyDown(slider, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    for (const key of ["n", "j", "p", "k"]) {
      fireEvent.keyDown(slider, { key, ctrlKey: true });
    }
    expect(onActiveRowId.mock.calls).toEqual([
      [visibleRows[1].id],
      [visibleRows[1].id],
      [visibleRows[0].id],
      [visibleRows[0].id],
    ]);
    expect(onSelectRow).toHaveBeenCalledTimes(2);
  });
});

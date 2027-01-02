import { act, cleanup, render } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { inspectorPanel } from "@/components/late-parts";
import { LayoutEditor } from "@/components/layout-editor/layout-editor";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";

/** The inspector's file, on its way until the test hands it over. */
const file = vi.hoisted(() => Promise.withResolvers<ComponentType<object>>());
vi.mock("@/components/late-parts", async () => {
  const { deferredComponent } = await import("@/lib/deferred-component");
  return { inspectorPanel: deferredComponent(() => file.promise, null) };
});

function Panel() {
  return <div data-layout-inspector-shell="" tabIndex={-1} />;
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

it("takes the focus from the app once the panel has loaded", async () => {
  const column = document.createElement("div");
  const opener = document.createElement("button");
  column.append(opener);
  document.body.append(column);
  opener.focus();
  render(<LayoutEditor column={column} />);
  act(() => {
    useLayoutEditorStore.getState().beginSession({
      entry: "keyboard",
      source: "direct_ui",
      startedAt: 0,
      origin: { kind: "tab" },
    });
  });
  expect(document.activeElement).toBe(opener);

  await act(async () => {
    file.resolve(Panel);
    await inspectorPanel.preload();
  });

  expect(document.activeElement).toBe(
    document.querySelector("[data-layout-inspector-shell]"),
  );
});

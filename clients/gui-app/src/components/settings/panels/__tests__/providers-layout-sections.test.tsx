import "../../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProviderSections } from "@/components/settings/panels/providers-layout";

const DEFAULT_INNER_WIDTH = window.innerWidth;

afterEach(() => {
  cleanup();
  window.innerWidth = DEFAULT_INNER_WIDTH;
});

function renderOneSection(): void {
  render(
    <ProviderSections
      providerId="codex"
      badge={null}
      action={null}
      footer={null}
      tabs={["skills"]}
      activeTab="skills"
      onActiveTabChange={() => undefined}
      inertTabs={[]}
      offHintNamesKey={false}
      canEnable
      environmentName={null}
      renderSection={() => null}
    />,
  );
}

describe("<ProviderSections /> with one section", () => {
  it("keeps the Section select on a phone", () => {
    window.innerWidth = 480;
    renderOneSection();

    expect(screen.getByRole("combobox", { name: "Section" })).toBeTruthy();
  });

  it("draws no tab row in a desktop window", () => {
    window.innerWidth = 1280;
    renderOneSection();

    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Section" })).toBeNull();
  });
});

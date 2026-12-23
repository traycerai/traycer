import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ProviderSwitcher,
  type ProviderSwitcherRow,
} from "@/components/settings/panels/provider-switcher";
import {
  listedProviderNames,
  openProviderName,
  openProviderSwitcher,
  pickProvider,
  providerOption,
} from "./provider-switcher-test-support";

afterEach(() => cleanup());

const ROWS: readonly ProviderSwitcherRow[] = [
  { providerId: "codex", enabled: true, subtitle: null },
  { providerId: "cursor", enabled: false, subtitle: "off" },
  { providerId: "claude-code", enabled: true, subtitle: "key" },
];

function renderSwitcher(statusFilter: boolean) {
  const onSelect = vi.fn();
  render(
    <ProviderSwitcher
      rows={ROWS}
      providerId="codex"
      onSelect={onSelect}
      statusFilter={statusFilter}
    />,
  );
  return { onSelect };
}

function search(query: string): void {
  openProviderSwitcher();
  fireEvent.change(screen.getByTestId("provider-rail-search-input"), {
    target: { value: query },
  });
}

describe("<ProviderSwitcher />", () => {
  it("lists every provider once opened, marking the current one", () => {
    renderSwitcher(true);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(openProviderName()).toBe("Codex");

    expect(listedProviderNames()).toEqual([
      "Codex",
      "Cursor off",
      "Claude Code key",
    ]);
    expect(providerOption("Codex").getAttribute("aria-current")).toBe("true");
    expect(providerOption("Cursor").getAttribute("aria-current")).toBeNull();
  });

  it("narrows the list by search without selecting anything", () => {
    const { onSelect } = renderSwitcher(true);

    search("cur");

    expect(listedProviderNames()).toEqual(["Cursor off"]);
    expect(openProviderName()).toBe("Codex");
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("filters the list by enabled state", () => {
    renderSwitcher(true);
    openProviderSwitcher();

    fireEvent.click(screen.getByRole("button", { name: "Disabled" }));
    expect(listedProviderNames()).toEqual(["Cursor off"]);

    fireEvent.click(screen.getByRole("button", { name: "Enabled" }));
    expect(listedProviderNames()).toEqual(["Codex", "Claude Code key"]);
  });

  it("offers no enabled-state filter when the page turns it off", () => {
    renderSwitcher(false);
    openProviderSwitcher();

    expect(screen.queryByRole("group", { name: "Show providers" })).toBeNull();
  });

  it("selects the picked provider and closes the list", () => {
    const { onSelect } = renderSwitcher(true);

    pickProvider("Claude Code");

    expect(onSelect).toHaveBeenCalledExactlyOnceWith("claude-code");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("says nothing matched and restores the list on clear", () => {
    renderSwitcher(true);

    search("zzz");
    expect(listedProviderNames()).toEqual([]);
    expect(screen.getByText(/No providers match/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(listedProviderNames()).toHaveLength(ROWS.length);
  });
});

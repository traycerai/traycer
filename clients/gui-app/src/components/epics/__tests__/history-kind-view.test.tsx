/**
 * All / Tasks / Factories in the sidebar, drawn by the real kind view over
 * the version the computer negotiated for `organization.history`.
 */
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoryKindRows } from "@/components/epics/history-kind-view";
import { useHistoryKindView } from "@/components/epics/use-history-kind-view";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  DEFAULT_HISTORY_SEARCH,
  patchHistorySearch,
} from "@/lib/history-search";

const negotiated: { version: NegotiatedMethodVersion } = { version: null };

vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => negotiated.version,
}));

vi.mock("@/lib/host", async (load) => ({
  ...(await load<typeof import("@/lib/host")>()),
  useOptionalHostClient: () => null,
}));

const FACTORIES_ONLY = patchHistorySearch(DEFAULT_HISTORY_SEARCH, {
  taskKinds: ["factory"],
});

function Kinds(): ReactNode {
  const view = useHistoryKindView({
    search: FACTORIES_ONLY,
    onSearchChange: () => {},
  });
  return view === null ? null : <HistoryKindRows view={view} />;
}

function kind(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("History's kind rows with a Type filter set", () => {
  afterEach(() => {
    cleanup();
    negotiated.version = null;
  });

  it.each([
    { name: "does not offer type filtering", version: false as const },
    { name: "is too old to filter by type", version: { major: 1, minor: 2 } },
  ])(
    "says to update, and keeps only All to choose, on a computer that $name",
    ({ version }) => {
      negotiated.version = version;
      render(
        <TooltipProvider>
          <Kinds />
        </TooltipProvider>,
      );

      expect(screen.getByText("Update to filter by type.")).not.toBeNull();
      expect(kind("Tasks").hasAttribute("disabled")).toBe(true);
      expect(kind("All").hasAttribute("disabled")).toBe(false);
    },
  );

  it("claims no update while the computer's version is not known yet", () => {
    render(
      <TooltipProvider>
        <Kinds />
      </TooltipProvider>,
    );

    expect(screen.queryByText(/^Update to/u)).toBeNull();
    expect(kind("Tasks").hasAttribute("disabled")).toBe(false);
  });
});

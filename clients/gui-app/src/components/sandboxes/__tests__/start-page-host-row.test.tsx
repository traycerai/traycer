import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { StartPageHostRow } from "@/components/sandboxes/opening-send-host-row";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { STAGED_NEW_TARGET } from "@/stores/composer/__tests__/staged-sandbox-fixtures";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";

const rows = vi.hoisted(() => ({ listed: [] as SandboxSummary[] }));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRow: (field: "id" | "hostId", id: string | null) =>
    rows.listed.find((row) => row[field] === id),
}));

const SURFACE = "shared-start-page-surface";

afterEach(() => {
  cleanup();
  useStagedSandboxStore.setState({ bySurface: {} });
});

describe("the computer under a Start page's box once its create is out", () => {
  it("is its own sandbox and state while another page stages one on the same surface", () => {
    rows.listed = [
      sandboxSummaryFixture({
        id: "sbx_mine",
        hostId: "host-mine",
        displayName: "my-box",
        state: "awake",
      }),
      sandboxSummaryFixture({
        id: "sbx_theirs",
        hostId: "host-theirs",
        displayName: "their-box",
        state: "stopping",
      }),
    ];
    const store = useStagedSandboxStore.getState();
    store.stage(SURFACE, STAGED_NEW_TARGET);
    store.report(SURFACE, {
      ownerId: "their-draft",
      createdSandboxId: "sbx_theirs",
    });

    render(
      <StartPageHostRow
        surfaceKey={SURFACE}
        draftId="my-draft"
        hostId="host-mine"
        stopRequested={false}
      />,
    );

    const row = screen.getByTestId("opening-send-host");
    expect(row.textContent).toContain("my-box");
    expect(row.textContent).toContain("Awake");
    expect(row.textContent).not.toContain("their-box");
  });
});

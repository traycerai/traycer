import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ArtifactExpandButton } from "@/components/artifacts/artifact-expand-button";
import { ArtifactExpansion } from "@/components/artifacts/artifact-expansion";
import { TooltipProvider } from "@/components/ui/tooltip";

const mobileViewport = vi.hoisted(() => ({ value: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => mobileViewport.value,
  isMobileViewport: () => mobileViewport.value,
}));

function renderButton(): void {
  render(
    <TooltipProvider>
      <ArtifactExpansion title="Doc" commentsInline>
        <ArtifactExpandButton />
      </ArtifactExpansion>
    </TooltipProvider>,
  );
}

describe("ArtifactExpandButton", () => {
  afterEach(() => {
    cleanup();
    mobileViewport.value = false;
  });

  it("offers Expand in the desktop layout", () => {
    renderButton();
    expect(screen.getByRole("button", { name: "Expand" })).toBeTruthy();
  });

  it("offers no Expand in the mobile layout", () => {
    mobileViewport.value = true;
    renderButton();
    expect(screen.queryByRole("button", { name: "Expand" })).toBeNull();
  });
});

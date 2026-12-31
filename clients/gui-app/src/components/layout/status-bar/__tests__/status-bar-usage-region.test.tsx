import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { StatusBarProviderSegment } from "@/components/layout/status-bar/status-bar-provider-segment";
import { StatusBarUsageScroller } from "@/components/layout/status-bar/status-bar-usage-scroller";
import type { StatusBarUsageDisplay } from "@/components/layout/status-bar/status-bar-usage-display";
import type {
  StatusBarProviderSegmentModel,
  StatusBarRateLimitCluster,
  StatusBarRateLimitWindow,
} from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import type { RateLimitProviderId } from "@/lib/rate-limit-providers";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";

/**
 * Register usage limits once on the cluster. The editor marks every
 * instance selected but anchors the ring on just one. In forced colors
 * every selected instance gets a static outline.
 */

const DISPLAY: StatusBarUsageDisplay = {
  percentMode: "used",
  showTimer: false,
  readingStyle: "bar",
};

function segment(
  providerId: RateLimitProviderId,
): StatusBarProviderSegmentModel {
  const limit: StatusBarRateLimitWindow = {
    windowKey: `${providerId}:five-hour`,
    kind: "session",
    label: "5h",
    labelIsDuration: true,
    usedPercent: 40,
    severity: "healthy",
    resetsAt: null,
  };
  return {
    providerId,
    profileId: null,
    account: null,
    hidden: false,
    state: "live",
    reason: null,
    chatCredential: null,
    fetching: false,
    retryOffered: false,
    windows: [limit],
    shown: [limit],
    tightest: limit,
  };
}

function cluster(): StatusBarRateLimitCluster {
  return {
    kind: "segments",
    segments: [segment("codex"), segment("claude-code")],
  };
}

function renderCluster(): void {
  render(
    <TooltipProvider>
      <StatusBarUsageScroller
        hostId="host-a"
        cluster={cluster()}
        testId="scroller"
      >
        <StatusBarProviderSegment
          segment={segment("codex")}
          display={DISPLAY}
        />
        <StatusBarProviderSegment
          segment={segment("claude-code")}
          display={DISPLAY}
        />
      </StatusBarUsageScroller>
    </TooltipProvider>,
  );
}

/**
 * Read registration from the editor. The DOM keeps data-layout-region
 * outside editing too, so right-click can resolve a region.
 */
function registered(): ReadonlyArray<Element> {
  const instances = [...useLayoutEditorStore.getState().instances.values()];
  return instances
    .filter((instance) => instance.regionId === "usageLimits")
    .map((instance) => instance.node);
}

beforeEach(() => {
  useLayoutEditorStore.getState().endSession();
  useLayoutEditorStore.setState({ instances: new Map() });
});

afterEach(() => {
  cleanup();
  useLayoutEditorStore.getState().endSession();
});

describe("the usage cluster as one region", () => {
  it("registers the row that holds every segment exactly once, not a segment", () => {
    renderCluster();
    act(() => {
      useLayoutEditorStore.getState().beginSession({
        entry: "pointer",
        source: "direct_ui",
        startedAt: 0,
        origin: { kind: "tab" },
      });
    });

    expect(registered()).toHaveLength(1);
    const node = registered()[0];
    const segments = [...document.querySelectorAll("[data-provider-id]")];

    expect(segments).toHaveLength(2);
    segments.forEach((one) => {
      expect(one.hasAttribute("data-layout-region")).toBe(false);
      expect(node.contains(one)).toBe(true);
    });
  });

  it("selects as one region, so no instance wears the static outline (L-23)", () => {
    renderCluster();
    act(() => {
      useLayoutEditorStore.getState().beginSession({
        entry: "pointer",
        source: "direct_ui",
        startedAt: 0,
        origin: { kind: "tab" },
      });
      useLayoutEditorStore.getState().select("usageLimits");
    });

    const selected = [...document.querySelectorAll('[data-selected="1"]')];

    expect(selected).toHaveLength(1);
    expect(selected[0].getAttribute("data-layout-anchor")).toBe("selected");
  });
});

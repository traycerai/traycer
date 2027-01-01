import { createElement, lazy } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { HeaderTab, TabKindModule } from "@/stores/tabs/types";
import { TAB_KIND_SPLIT_ELIGIBILITY } from "@/stores/tabs/tab-kind-policy";

const sampleWorkspaceSurface = lazy(() =>
  import("@/components/sample-workspace/sample-workspace-surface").then(
    (module) => ({ default: module.SampleWorkspaceSurface }),
  ),
);
const tab: Extract<HeaderTab, { kind: "sample-workspace" }> = {
  kind: "sample-workspace",
  id: "sample-workspace",
  route: "/sample-workspace",
  // The canvas names the content. Keep the mode short to avoid clipping.
  name: "Customizing",
  // The same sliders the "Customize Layout" menu item wears.
  icon: SlidersHorizontal,
  canDuplicate: false,
  canOpenInNewWindow: false,
  // Match the dotted editor frame. Warning marks an unusual mode without
  // implying failure. Fill the active silhouette inside its ordinary border
  // and keep the inactive bottom cap outside the passive dim.
  //
  // Use the warning foreground for both tab and frame. The `--warning` tint
  // measures 2.56:1 to 2.95:1 against these surfaces in every light palette,
  // under the 3:1 a non-text indicator owes, exactly as `--ring` did for the
  // selection ring (L-78). Both halves are measured in
  // `layout-editor/__tests__/layout-editor-contrast.test.ts`.
  appearance: { colors: ["var(--warning-foreground)"] },
};
export const sampleWorkspaceTabModule: TabKindModule<"sample-workspace", null> =
  {
    kind: "sample-workspace",
    build: () => tab,
    descriptor: {
      kind: "sample-workspace",
      surface: {
        render: (tab) =>
          createElement(sampleWorkspaceSurface, { tabId: tab.id }),
        canonicalRoute: (tab) => tab.route,
        splitEligibility: TAB_KIND_SPLIT_ELIGIBILITY["sample-workspace"],
        duplication: "forbidden",
        singleton: "per-window",
        newWindow: "none",
        readinessScope: "none",
        durableState: { owner: "none", eviction: "reconstruct" },
      },
      duplicate: () => null,
      resolveIntent: () => ({ kind: "sample-workspace" }),
      routeOptions: () => ({ to: "/sample-workspace" }),
      activate: () => undefined,
      requestClose: (tab, close) => {
        close({ kind: tab.kind, id: tab.id });
      },
      openInNewWindow: () => undefined,
      matchesPath: (tab, pathname) => pathname === tab.route,
    },
  };

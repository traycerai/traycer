import { useEffect, useRef, useState, type ReactNode } from "react";
import { InspectorShell } from "@/components/layout-editor/inspector/inspector-shell";
import {
  LayoutAllSettings,
  LayoutAreaLevel,
} from "@/components/layout-editor/inspector/layout-form";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import { LayoutUsageProvider } from "@/components/layout-editor/inspector/provider-limit-windows";
import { SessionReviewLevel } from "@/components/layout-editor/inspector/session-changes";
import type { SurfaceGroupId } from "@/components/layout-editor/regions/region-grammar";
import { SurfacePlacementBar } from "@/components/layout-editor/surface-placement-bar";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { closeLayoutEditor } from "@/lib/layout/editor-session";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";

/**
 * What `LayoutEditor` docks beside the app while a session is live.
 *
 * The matching page provider lives in appearance-settings-panel.tsx.
 *
 * The panel's own controls are real controls, so their hover labels open.
 * `SampleSceneProvider` suppresses tooltips for the whole shell while a session
 * is live - the canvas is a picture of the app and a label over it covers the
 * hover chip - and it cannot exclude this panel, which is a DOM sibling of the
 * column but a React descendant of that provider. Published beside the form
 * host for the same reason it is: once, at the root of the inspector.
 */
export function InspectorPanel(): ReactNode {
  return (
    <TooltipsSuppressedProvider value={false}>
      <LayoutFormHostContext value="inspector">
        <LayoutUsageProvider>
          <InspectorBody />
        </LayoutUsageProvider>
      </LayoutFormHostContext>
      {/* Portalled over the canvas, but a React child here so its labels
        open like the panel's own. */}
      <SurfacePlacementBar />
    </TooltipsSuppressedProvider>
  );
}

/**
 * Which level the inspector shows: All settings, the area the editor store
 * has open (`openArea`, or a canvas selection), or the session's change list
 * over either.
 *
 * Separate from the root so that none of it - least of all the notification
 * feed the relay row reads - is subscribed to while the editor is closed.
 */
function InspectorBody(): ReactNode {
  const area = useLayoutEditorStore((state) => state.area);
  const reviewing = useLayoutEditorStore((state) => state.reviewingSession);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [leftArea, setLeftArea] = useState(area);
  const reviewedRef = useRef(reviewing);

  // Back from the session's change list, focus lands on the Review that
  // opened it, which comes back as the list goes. Only when focus went down
  // with the list: leaving it for an area mounts that level's back row, which
  // has already taken focus by the time this runs.
  useEffect(() => {
    const left = reviewedRef.current && !reviewing;
    reviewedRef.current = reviewing;
    if (!left) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    rootRef.current
      ?.closest("[data-layout-inspector-shell]")
      ?.querySelector<HTMLElement>("[data-session-review-trigger]")
      ?.focus();
  }, [reviewing]);

  // Back at All settings, focus lands on the area row the user left, so the
  // keyboard is where the eye is. Tracked during render (the previous area is
  // gone by the time an effect could read it).
  if (leftArea !== area && area !== null) setLeftArea(area);
  useEffect(() => {
    if (area !== null || leftArea === null) return;
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-layout-area="${leftArea}"]`)
      ?.focus();
  }, [area, leftArea]);

  return (
    <InspectorShell onExit={closeLayoutEditor}>
      <div ref={rootRef}>
        <InspectorLevel reviewing={reviewing} area={area} />
      </div>
    </InspectorShell>
  );
}

function InspectorLevel(props: {
  readonly reviewing: boolean;
  readonly area: SurfaceGroupId | null;
}): ReactNode {
  const { reviewing, area } = props;
  if (reviewing) return <SessionReviewLevel />;
  if (area === null) return <LayoutAllSettings />;
  // Keyed on the area, so arriving at one re-homes focus onto its back row
  // rather than leaving it on the row that opened it.
  return <LayoutAreaLevel key={area} area={area} />;
}

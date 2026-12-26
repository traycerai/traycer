/** The layout editor's Composer rows, for the `chat-tile-call*` suites. */
import type { ReactNode } from "react";
import { LayoutFormHostContext } from "@/components/layout-editor/inspector/layout-form-host";
import { SurfaceSection } from "@/components/layout-editor/inspector/surface-section";
import { useLayoutSnapshot } from "@/stores/layout/layout-store";

export function ComposerRows(): ReactNode {
  const snapshot = useLayoutSnapshot();
  return (
    <LayoutFormHostContext value="inspector">
      <SurfaceSection
        surface="composer"
        snapshot={snapshot}
        openRows={[]}
        onToggleRow={() => {}}
        onSelectRow={null}
        selectedRow={null}
      />
    </LayoutFormHostContext>
  );
}

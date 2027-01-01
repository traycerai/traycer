import { useLayoutEditorFitsWindow } from "@/lib/layout/editor-width";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { useEffect, type ReactNode } from "react";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { SampleSceneContext } from "./sample-scene-context";
/** Covers the real shell as well as the sample body. */
export function SampleSceneProvider({
  children,
}: {
  readonly children: ReactNode;
}) {
  // The sample workspace is a desktop-width scene: below the editor's width
  // threshold Settings' Layout tab is the form, so a sample tab left
  // open on a narrow window has nothing to be a canvas for. The SAME threshold
  // the door and the session watcher read (L-64), never a second breakpoint.
  const fits = useLayoutEditorFitsWindow();
  useEffect(() => {
    if (!fits)
      tabCommandCoordinator.closeRefAfterConfirmed({
        kind: "sample-workspace",
        id: "sample-workspace",
      });
  }, [fits]);
  // A live session IS the sample scene (L-87): the tab and the session have
  // one lifetime, so there is no second thing to ask about.
  const sample = useLayoutEditorStore((state) => state.session !== null);
  return (
    <SampleSceneContext.Provider value={sample}>
      {/* Suppress hover labels across the whole canvas, including the rail,
          tabs and status bar outside the body. The inspector opts out. */}
      <TooltipsSuppressedProvider value={sample}>
        {children}
      </TooltipsSuppressedProvider>
    </SampleSceneContext.Provider>
  );
}

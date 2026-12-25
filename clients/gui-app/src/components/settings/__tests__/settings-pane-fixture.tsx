import { useRef, type ReactNode } from "react";
import { useSettingsAnchorReveal } from "@/components/settings/use-settings-anchor-reveal";
import type { SettingsSectionId } from "@/lib/settings-sections";

const pageLoaded = () => true;

/** A Settings surface's pane around its page, with the pane's own watcher. */
export function SettingsPane(props: {
  readonly section: SettingsSectionId;
  readonly children: ReactNode;
}): ReactNode {
  const paneRef = useRef<HTMLDivElement | null>(null);
  useSettingsAnchorReveal(props.section, paneRef, pageLoaded);
  return (
    <div ref={paneRef} data-settings-panel-pane="">
      {props.children}
    </div>
  );
}

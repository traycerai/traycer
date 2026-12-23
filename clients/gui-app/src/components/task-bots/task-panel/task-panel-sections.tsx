import type { ReactNode } from "react";
import { EpicLeftPanelSlots } from "@/components/epic-canvas/sidebar/epic-sidebar";
import type { RailPanelId } from "@/lib/left-panel-ids";
import { PanelGroupHeading } from "./task-panel-parts";

/**
 * A sidebar panel in the phone's drawer: its title and header actions over
 * its body, which fills the height left.
 */
export function TaskPanelSection(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly panelId: RailPanelId;
}): ReactNode {
  const { epicId, tabId } = props;
  return (
    <EpicLeftPanelSlots epicId={epicId} panelId={props.panelId}>
      {(panel) => (
        <section
          className="flex min-h-0 flex-1 flex-col"
          data-testid={`task-panel-section-${props.panelId}`}
        >
          <PanelGroupHeading
            label={panel.title}
            count={null}
            add={
              panel.Add === null ? null : (
                <panel.Add epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
            end={
              panel.Actions === null ? null : (
                <panel.Actions epicId={epicId} tabId={tabId} mode="normal" />
              )
            }
          />
          {panel.Subtitle === null ? null : (
            <div className="px-2 pb-1">
              <panel.Subtitle epicId={epicId} tabId={tabId} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col overflow-auto">
            <panel.Body epicId={epicId} tabId={tabId} />
          </div>
        </section>
      )}
    </EpicLeftPanelSlots>
  );
}

import type { ReactNode } from "react";
import type { FactoryDashboardPreview } from "@traycer/protocol/host/factory-dashboard";
import { AgentLabel } from "@/components/factory-dashboard/changes/agent-label";
import {
  BarButton,
  ChangeBar,
} from "@/components/factory-dashboard/changes/change-bar";
import type { ChangeSurface } from "@/components/factory-dashboard/changes/use-change-surface";
import { formForTab } from "@/components/factory-dashboard/dashboard-selection";
import { answerKey } from "@/hooks/factory-dashboard/use-dashboard-change-writes";
import {
  addsTab,
  previewSentence,
} from "@/lib/factory-dashboard/dashboard-preview";

/** The open tab is a preview: what it adds and takes away, and its answer. */
export function PreviewBar(props: {
  readonly surface: ChangeSurface;
  readonly preview: FactoryDashboardPreview;
}): ReactNode {
  const { preview, surface } = props;
  const { client, dashboard, epicId, open, selection, writes } = surface;
  const { requestId } = preview;
  const added = addsTab(preview, open.tab.tabId);
  const busy = writes.holder !== null;
  const askAgain = (): void => selection.begin(formForTab(open));
  return (
    <ChangeBar
      testId="dashboard-preview-bar"
      title={
        <>
          Preview from{" "}
          <AgentLabel
            client={client}
            epicId={epicId}
            agentId={preview.agentId}
            starts={false}
          />
          {added ? `: a new tab, ${open.tab.title}` : null}
        </>
      }
      lines={[
        [
          previewSentence({
            preview,
            tabs: dashboard.tabs,
            openTabId: open.tab.tabId,
          }),
          waitText(preview, added),
        ]
          .filter((line) => line !== null)
          .join(" "),
      ]}
      actions={
        surface.asksBy === "request" ? (
          <>
            <BarButton
              label="Discard"
              look="ghost"
              className={undefined}
              pending={writes.holder === answerKey("discard", requestId)}
              busy={busy}
              onPress={() => void writes.answer("discard", requestId)}
            />
            {preview.stale ? (
              <BarButton
                label="Ask again"
                look="default"
                className={undefined}
                pending={false}
                busy={busy}
                onPress={askAgain}
              />
            ) : (
              <>
                <BarButton
                  label="Ask for a change"
                  look="outline"
                  className={undefined}
                  pending={false}
                  busy={busy}
                  onPress={askAgain}
                />
                <BarButton
                  label="Keep"
                  look="default"
                  className={undefined}
                  pending={writes.holder === answerKey("keep", requestId)}
                  busy={busy}
                  onPress={() => void writes.answer("keep", requestId)}
                />
              </>
            )}
          </>
        ) : null
      }
    />
  );
}

function waitText(preview: FactoryDashboardPreview, added: boolean): string {
  if (preview.stale)
    return "The dashboard changed after this preview was made, so it can no longer be kept.";
  return added
    ? "The tab is not added until you keep it."
    : "Nothing is saved until you keep it.";
}

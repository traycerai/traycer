import { Copy, LockKeyhole } from "lucide-react";
import { SidebarPanelEmptyState } from "@/components/epic-canvas/sidebar/sidebar-panel-empty-state";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { environmentLabel, type EnvironmentName } from "./environment-view";

type NoticeProps = {
  readonly home: EnvironmentName | null;
  readonly access:
    | { readonly kind: "removed"; readonly draft: string }
    | { readonly kind: "denied" };
  readonly onAsk: (() => void) | null;
};

function accessDescription(
  { home, access, onAsk }: NoticeProps,
  draft: string,
) {
  let ask = "";
  if (home && onAsk) {
    ask =
      access.kind === "removed"
        ? `You can ask ${home.name}’s Editors to add you back.`
        : `Your request goes to ${home.name}’s Editors.`;
  }
  const preserved =
    draft.length > 0 ? "Your unsent message is saved on this computer. " : "";
  return preserved + ask || null;
}

export function TaskAccessNotice(props: NoticeProps) {
  const { home, access, onAsk } = props;
  const label = home && environmentLabel(home);
  const draft = access.kind === "removed" ? access.draft : "";
  return (
    <div
      role="status"
      className="flex h-full items-center justify-center bg-canvas text-ui-sm text-canvas-foreground [&_p:first-child]:text-foreground [&_p:nth-child(2)]:text-muted-foreground"
    >
      <SidebarPanelEmptyState
        icon={LockKeyhole}
        title={
          access.kind === "removed" && label
            ? `You no longer have access to ${label}.`
            : "You don’t have access to this task."
        }
        description={accessDescription(props, draft)}
        testId={undefined}
        action={
          <div className="flex w-full max-w-sm flex-col gap-3">
            {draft.length > 0 ? (
              <Textarea
                aria-label="Unsent message"
                readOnly
                value={draft}
                className="resize-none"
              />
            ) : null}
            <div className="flex flex-wrap justify-center gap-2">
              {draft.length > 0 ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void navigator.clipboard.writeText(draft)}
                >
                  <Copy />
                  Copy message
                </Button>
              ) : null}
              {onAsk === null || home === null ? null : (
                <Button size="sm" onClick={onAsk}>
                  {access.kind === "removed"
                    ? "Ask to join"
                    : `Ask to join ${label}`}
                </Button>
              )}
            </div>
          </div>
        }
      />
    </div>
  );
}

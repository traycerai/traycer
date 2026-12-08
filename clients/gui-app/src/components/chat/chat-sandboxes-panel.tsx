import { Fragment, useState, type ReactNode } from "react";
import { Box, ChevronDown } from "lucide-react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useChatDockSectionAttached } from "@/components/chat/chat-dock-compact-context";
import { ChatDockAttachedPanelBody } from "@/components/chat/chat-dock-attached-panel";
import { CHAT_DOCK_PANEL_LIST } from "@/components/chat/chat-dock-panel-row";
import { SandboxStateDot } from "@/components/sandboxes/sandbox-status-row";
import {
  chatAgentSandboxStateCounts,
  type ChatAgentSandboxStateCount,
} from "@/lib/sandboxes/chat-agent-sandboxes";
import type { SandboxStatusTone } from "@/lib/sandboxes/sandbox-status-row";
import { cn } from "@/lib/utils";

/**
 * The dock's Sandboxes member: the sandboxes this chat's agent created, one
 * row each.
 *
 * A full row opens with its rows showing, unlike its siblings. Their headers
 * already say what matters (`2 running`); a sandbox's row is where its state,
 * how long it has been awake and its actions are, and an awake sandbox the
 * person cannot see is the thing this member exists to prevent.
 *
 * `row` draws one sandbox. It is the caller's because a row acts on a real
 * sandbox in a chat and on nothing in the layout editor's sample workspace,
 * which mounts this same panel.
 */
export function ChatSandboxesPanel(props: {
  readonly sandboxes: ReadonlyArray<SandboxSummary>;
  readonly row: (sandbox: SandboxSummary) => ReactNode;
  readonly scrollRegionMaxHeightClass: string;
  /** A hairline above this panel, because a sibling drew before it in the
   *  dock's shared frame (L-97). */
  readonly separated: boolean;
}): ReactNode {
  // Attached above the composer because its pill is the open one (L-142).
  const attached = useChatDockSectionAttached("sandboxes");
  const [open, setOpen] = useState(true);

  // The list's inset and gap are the dock's shared ones, so this panel's
  // content starts on the same left edge as its siblings'. The rows are not
  // the one-line dock row: a sandbox's row is the status row its chat card
  // draws, two lines with its actions.
  const rows = (
    <ul className={cn("m-0 list-none", CHAT_DOCK_PANEL_LIST)}>
      {props.sandboxes.map((sandbox) => (
        <li key={sandbox.id} className="min-w-0">
          {props.row(sandbox)}
        </li>
      ))}
    </ul>
  );

  if (attached) {
    return (
      <ChatDockAttachedPanelBody section="sandboxes" testId="sandboxes-list">
        {rows}
      </ChatDockAttachedPanelBody>
    );
  }

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn(props.separated ? "border-t border-border/50" : null)}
      data-testid="sandboxes-panel"
      variant="panel"
    >
      <div className="flex items-stretch">
        <ChatSandboxesHeader
          open={open}
          states={chatAgentSandboxStateCounts(props.sandboxes)}
        />
      </div>
      <CollapsibleContent>
        <div
          data-testid="sandboxes-list"
          data-native-scrollbar="true"
          className={cn(
            "overflow-y-auto border-t border-border/50",
            props.scrollRegionMaxHeightClass,
          )}
        >
          {rows}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * A sandbox row's own padding inside the panel's list: the horizontal inset
 * the dock's one-line rows keep, and room above and below for two lines.
 * Shared by the chat and the sample workspace so the two cannot pad apart.
 */
export const CHAT_SANDBOXES_ROW_CLASS = "rounded-md px-2 py-1.5";

const STATE_TONE: Record<SandboxStatusTone, string> = {
  success: "text-success-foreground",
  info: "text-info-foreground",
  warning: "text-warning-foreground",
  destructive: "text-destructive",
  muted: "text-muted-foreground",
};

/**
 * The full row's header: the member's glyph and name, and how many sandboxes
 * are in each state, `● 2 awake · ○ 1 suspended`. Each count has its state's
 * colour and dot as the rows' pills draw them, so the header and the rows
 * under it say a state in the same mark.
 */
export function ChatSandboxesHeader(props: {
  readonly open: boolean;
  readonly states: ReadonlyArray<ChatAgentSandboxStateCount>;
}): ReactNode {
  return (
    <CollapsibleTrigger
      className="group/sandboxes flex min-w-0 flex-1 items-center text-left"
      variant="panel"
    >
      <ChevronDown
        aria-hidden
        className={cn(
          "size-3 shrink-0 text-muted-foreground/70 transition-transform",
          props.open ? null : "-rotate-90",
        )}
      />
      <Box aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 text-ui-xs font-medium text-foreground/85">
        Sandboxes
      </span>
      <span aria-hidden className="shrink-0 text-muted-foreground/40">
        ·
      </span>
      <span
        data-testid="sandboxes-header-states"
        className="flex min-w-0 items-center gap-1.5 overflow-hidden"
      >
        {props.states.map((state, index) => (
          <Fragment key={state.pill.word}>
            {index === 0 ? null : (
              <span aria-hidden className="shrink-0 text-muted-foreground/40">
                ·
              </span>
            )}
            <span
              data-testid="sandboxes-header-state"
              className={cn(
                "flex min-w-0 items-center gap-1.5 text-ui-xs",
                STATE_TONE[state.pill.tone],
              )}
            >
              <SandboxStateDot dot={state.pill.dot} />
              <span className="truncate tabular-nums">
                {`${state.count} ${state.pill.word.toLowerCase()}`}
              </span>
            </span>
          </Fragment>
        ))}
      </span>
    </CollapsibleTrigger>
  );
}

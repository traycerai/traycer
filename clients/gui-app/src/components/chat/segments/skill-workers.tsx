import { useState, type ReactNode } from "react";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import { useOpenA2AMessagePeer } from "@/hooks/agent/use-open-a2a-message-peer";
import { cn } from "@/lib/utils";
import type { SkillChangeWorker } from "@/stores/composer/chat-store";
import { leastWidthOf } from "./changed-skills";
import type {
  SkillChangeStanding,
  SkillHome,
  SkillWorker,
} from "./skill-change-standing";
import { useOpenAfterMenu } from "./use-open-after-menu";
import { skillOpener } from "./use-skill-change-standings";
import {
  shortWorkerName,
  skillWorkersPhrase,
  workersBehind,
} from "./worker-skills";

/** The one worker a row names, which opens its chat. */
export function SkillWorkerLink(props: {
  readonly worker: SkillChangeWorker;
}): ReactNode {
  const { chatId, name, deleted } = props.worker;
  const peer = useA2AMessagePeer(chatId, null);
  const openPeer = useOpenA2AMessagePeer();
  // Its chat is gone, or this person cannot open it.
  const open =
    deleted || peer === null || peer.bot !== null
      ? null
      : () => {
          openPeer(peer, name);
        };
  const short = shortWorkerName(name);
  const words = (
    <span className="min-w-0 truncate font-normal text-foreground/75">
      {short}
    </span>
  );
  const placed = cn(
    "pointer-events-auto relative shrink-9999",
    leastWidthOf(short),
  );
  return (
    <TooltipWrapper
      label={short === name ? null : name}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {open === null ? (
        <span className={cn("flex", placed)}>{words}</span>
      ) : (
        <Button
          type="button"
          variant="plain-link"
          size="inline"
          data-find-include="true"
          onClick={open}
          className={placed}
        >
          {words}
        </Button>
      )}
    </TooltipWrapper>
  );
}

/**
 * How many workers made a row's changes, which opens each change: who made it
 * and when, in the order they were made. A press opens that change.
 */
export function WorkerChangesButton(props: {
  readonly made: readonly SkillChangeStanding[];
  /** The row only counts the skills, so each change says which it is of. */
  readonly namesSkills: boolean;
  readonly home: SkillHome | null;
}): ReactNode {
  const { made, namesSkills, home } = props;
  const [open, setOpen] = useState(false);
  const { triggerRef, openAfterMenu, onCloseAutoFocus } = useOpenAfterMenu();
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="plain-link"
          size="inline"
          // Opens on a finished click, as the row itself does.
          onPointerDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            setOpen(!open);
          }}
          className="pointer-events-auto relative min-w-8 shrink"
        >
          <span className="min-w-0 truncate font-normal text-foreground/75 underline decoration-foreground/30 underline-offset-2">
            {skillWorkersPhrase(workersBehind(made))}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={onCloseAutoFocus}
        className="w-max max-w-[min(90vw,36rem)]"
      >
        {made.flatMap((standing) =>
          standing.change.by === null
            ? []
            : [
                <WorkerChangeItem
                  key={standing.change.version}
                  standing={standing}
                  by={standing.change.by}
                  namesSkill={namesSkills}
                  home={home}
                  openAfterMenu={openAfterMenu}
                />,
              ],
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkerChangeItem(props: {
  readonly standing: SkillChangeStanding;
  readonly by: SkillWorker;
  readonly namesSkill: boolean;
  readonly home: SkillHome | null;
  readonly openAfterMenu: (open: () => void) => void;
}): ReactNode {
  const { standing, by } = props;
  const open = skillOpener(props.home, {
    skillId: standing.change.skillId,
    opens: standing.opens,
  });
  return (
    <DropdownMenuItem
      disabled={open === null}
      onSelect={() => {
        if (open !== null) props.openAfterMenu(open);
      }}
    >
      <span className="min-w-0 flex-auto truncate pr-6">
        {shortWorkerName(by.worker.name)}
      </span>
      {props.namesSkill ? (
        <span className="min-w-0 truncate text-ui-xs text-muted-foreground">
          {standing.name}
        </span>
      ) : null}
      <span className="shrink-0 text-ui-xs text-muted-foreground">
        <ChatMessageTimestamp
          timestamp={by.changedAt}
          separated={false}
          instanceId={standing.change.version}
        />
      </span>
    </DropdownMenuItem>
  );
}

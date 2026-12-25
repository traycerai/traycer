import { useState, type ReactNode } from "react";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import { useOpenA2AMessagePeer } from "@/hooks/agent/use-open-a2a-message-peer";
import type { SkillChangeWorker } from "@/stores/composer/chat-store";
import { A2APeerPicture } from "./a2a-peer-picture";
import {
  shortWorkerName,
  skillWorkersPhrase,
  type SkillWorker,
} from "./worker-skills";

/** The one worker a row names, which opens its chat. */
export function SkillWorkerLink(props: {
  readonly worker: SkillChangeWorker;
}): ReactNode {
  const { name } = props.worker;
  const { open } = useWorkerChat(props.worker);
  const short = shortWorkerName(name);
  const words = (
    <span className="min-w-0 truncate font-normal text-foreground/75">
      {short}
    </span>
  );
  return (
    <TooltipWrapper
      label={short === name ? null : name}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {open === null ? (
        <span className="pointer-events-auto relative flex min-w-8 shrink-9999">
          {words}
        </span>
      ) : (
        <Button
          type="button"
          variant="plain-link"
          size="inline"
          data-find-include="true"
          onClick={open}
          className="pointer-events-auto relative min-w-8 shrink-9999"
        >
          {words}
        </Button>
      )}
    </TooltipWrapper>
  );
}

/** The several workers a row counts, which opens who they are. */
export function SkillWorkersButton(props: {
  readonly workers: readonly SkillWorker[];
}): ReactNode {
  const { workers } = props;
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="plain-link"
          size="inline"
          data-find-include="true"
          // Opens on a finished click, as the row itself does.
          onPointerDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            setOpen(!open);
          }}
          className="pointer-events-auto relative shrink-0"
        >
          <span className="font-normal text-foreground/75 underline decoration-foreground/30 underline-offset-2">
            {skillWorkersPhrase(workers)}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-max max-w-[min(90vw,28rem)]"
      >
        <SkillWorkerItems workers={workers} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Workers as menu entries: each opens its chat, and says when it made its latest change. */
export function SkillWorkerItems(props: {
  readonly workers: readonly SkillWorker[];
}): ReactNode {
  return props.workers.map((each) => (
    <SkillWorkerItem key={each.worker.chatId} {...each} />
  ));
}

function SkillWorkerItem({ worker, changedAt }: SkillWorker): ReactNode {
  const { peer, open } = useWorkerChat(worker);
  return (
    <DropdownMenuItem disabled={open === null} onSelect={() => open?.()}>
      <A2APeerPicture peer={peer} glyphClassName="text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate pr-6">
        {shortWorkerName(worker.name)}
      </span>
      <DropdownMenuShortcut className="shrink-0">
        <ChatMessageTimestamp
          timestamp={changedAt}
          separated={false}
          instanceId={worker.chatId}
        />
      </DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}

/** A worker's chat, and what opens it: `null` once it is gone, or where this person cannot open it. */
function useWorkerChat(worker: SkillChangeWorker) {
  const peer = useA2AMessagePeer(worker.chatId, null);
  const openPeer = useOpenA2AMessagePeer();
  return {
    peer,
    open:
      worker.deleted || peer === null || peer.bot !== null
        ? null
        : () => {
            openPeer(peer, worker.name);
          },
  };
}

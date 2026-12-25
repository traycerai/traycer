import type { ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import type { BotGitlabWrites } from "@/hooks/bot-connectors/use-bot-gitlab";
import { BOT_CHANNELS_COPY } from "../bot-channels-copy";
import { gitlabRemovalLine, type GitlabBot } from "./gitlab-channel-model";
import type { GitlabTriggers } from "./use-gitlab-triggers";

function removalLine(bot: GitlabBot, triggers: GitlabTriggers): string | null {
  switch (triggers.read) {
    case "done":
      return gitlabRemovalLine(bot, triggers.rows.length);
    case "reading":
      return null;
    case "failed":
      return "Couldn't load Triggers.";
  }
}

/** Remove stops the bot's triggers, so it waits until they can be named. */
export function GitlabRemoveQuestion(props: {
  readonly open: boolean;
  readonly writes: BotGitlabWrites;
  readonly bot: GitlabBot;
  readonly name: string;
  readonly triggers: GitlabTriggers;
  readonly returnFocusTo: HTMLElement | null;
  readonly onClose: () => void;
}): ReactNode {
  const { writes, triggers, onClose } = props;
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      returnFocusTo={props.returnFocusTo}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Remove ${props.name} from GitLab?`}
      description={removalLine(props.bot, triggers)}
      cascadeSummary={null}
      blockedReason={triggers.read === "done" ? null : ""}
      actionLabel="Remove"
      isPending={writes.holder === "remove"}
      onConfirm={() =>
        void writes.write({ op: "remove" }).then((failure) => {
          onClose();
          if (failure !== null) toast.error("Couldn't remove");
        })
      }
    >
      {triggers.read === "failed" ? (
        <div className="px-5 pb-5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={triggers.retryRead}
          >
            {BOT_CHANNELS_COPY.retry}
          </Button>
        </div>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

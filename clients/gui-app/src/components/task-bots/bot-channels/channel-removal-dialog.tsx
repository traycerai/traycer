import { useState, type ReactNode } from "react";
import type { ChatService } from "@traycer/protocol/environment/connector-chat-services";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { discordRemovalLine } from "./discord/discord-row-model";
import { slackRemovalLine } from "./slack-row-model";
import { teamsRemovalLine, type ConnectedTeamsApp } from "./teams-row";
import { TEAMS_ROW_COPY } from "./teams-row-copy";

type Removal =
  | {
      readonly provider: "discord";
      readonly name: string;
      readonly server: string | null;
      readonly remove: () => Promise<unknown>;
    }
  | {
      readonly provider: "slack";
      readonly handle: string;
      readonly service: ChatService | null;
      readonly remove: () => Promise<boolean>;
    }
  | {
      readonly provider: "teams";
      readonly app: ConnectedTeamsApp;
      readonly appStays: boolean;
      readonly send: (write: {
        op: "disconnect";
        installKey: string;
      }) => Promise<boolean>;
    };

function question(action: Removal) {
  switch (action.provider) {
    case "discord":
      return {
        title: `Remove ${action.name} from Discord?`,
        description: discordRemovalLine(action.server),
        remove: action.remove,
      };
    case "slack":
      return {
        title: `Remove ${action.handle} from Slack?`,
        description: slackRemovalLine(action.service),
        remove: action.remove,
      };
    case "teams":
      return {
        title: TEAMS_ROW_COPY.removeTitle(action.app.name),
        description: teamsRemovalLine(action.app, action.appStays),
        remove: () =>
          action.send({ op: "disconnect", installKey: action.app.installKey }),
      };
  }
}

/** The same question, single press and refusal in Channels and Settings. */
export function ChannelRemovalDialog(props: {
  readonly action: Removal;
  readonly opener: HTMLElement | null;
  readonly busy: boolean;
  readonly blocked: boolean;
  /** Channels retains the failure beside the service after the dialog closes. */
  readonly failureOnRow?: boolean;
  readonly close: () => void;
}): ReactNode {
  const slot = useWriteSlot<"remove">();
  const [failed, setFailed] = useState(false);
  const { title, description, remove } = question(props.action);
  const confirm = async () => {
    const release = slot.take("remove");
    if (!release) return;
    setFailed(false);
    const result = await remove()
      .catch(() => false)
      .finally(release);
    if (result === false && !props.failureOnRow) setFailed(true);
    else props.close();
  };
  return (
    <ConfirmDestructiveDialog
      open
      returnFocusTo={props.opener}
      onOpenChange={props.close}
      title={title}
      description={description}
      cascadeSummary={null}
      blockedReason={props.blocked ? "" : null}
      actionLabel="Remove"
      isPending={props.busy || slot.holder !== null}
      onConfirm={() => void confirm()}
    >
      {failed ? (
        <p role="alert" className="px-5 pb-5 text-ui-sm text-destructive">
          Couldn't remove it. Try again.
        </p>
      ) : null}
    </ConfirmDestructiveDialog>
  );
}

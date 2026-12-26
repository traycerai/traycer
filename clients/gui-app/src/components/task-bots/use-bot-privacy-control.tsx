import { useState, type ReactNode } from "react";
import { EyeOff, Users } from "lucide-react";
import { toast } from "sonner";
import {
  hierarchyCloudChat,
  type SidebarChatSharingValue,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import type { SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useEpicSetCloudChatVisibility } from "@/hooks/epic/use-epic-chat-visibility-mutations";
import {
  botPrivacyCounts,
  countsAreEmpty,
  makeBotPrivateDescription,
  shareBotKeepsPrivateNote,
  type BotPrivacyCounts,
  type ChatCounts,
} from "@/lib/chats/chat-privacy-hierarchy";
import { useChatSharingInFlight } from "@/lib/chats/chat-sharing-inflight";
import { displayTitle } from "@/lib/display-title";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const NO_CHATS: BotPrivacyCounts = {
  becomingPrivate: { threads: 0, workers: 0 },
  stayingPrivate: { threads: 0, workers: 0 },
};

/** Make private's confirm, for a bot whose shared chats go private with it. */
interface MakePrivateConfirm {
  /** False while it closes, so focus goes back to its opener first. */
  readonly open: boolean;
  readonly botName: string;
  readonly opener: HTMLElement | null;
}

/** A bot's Make private or Share with task, for its owner. */
export interface BotPrivacyControl {
  /** What pressing it does: the opposite of what the bot is now. */
  readonly action: "make-private" | "share";
  readonly disabled: boolean;
  readonly pending: boolean;
  /** Presses it; `opener` is where a confirm gives focus back. */
  readonly select: (opener: HTMLElement | null) => void;
}

export interface BotPrivacy {
  /** `null` where the bot offers no privacy control. */
  readonly control: BotPrivacyControl | null;
  readonly confirmOpen: boolean;
  /** Make private's confirm, drawn where the control is. */
  readonly confirm: ReactNode;
}

/** Whether collaborators see a bot, and the write that changes it. */
export interface BotVisibility {
  /** `null` where the bot offers no privacy control. */
  readonly isPrivate: boolean | null;
  readonly disabled: boolean;
  readonly pending: boolean;
  /** Its chats collaborators see now, which go private with it. */
  readonly becomingPrivate: ChatCounts;
  /** Answers whether it landed. Sharing says which chats stay private. */
  readonly write: (isPrivate: boolean) => Promise<boolean>;
}

/**
 * A bot's visibility, for its owner on a task they can edit, where the host
 * and the server both keep privacy down a bot's chats.
 */
export function useBotVisibility(args: {
  readonly epicId: string;
  readonly sharing: SidebarChatSharingValue;
  readonly botId: string;
  readonly mayManage: boolean;
}): BotVisibility {
  const { epicId, sharing } = args;
  const setVisibility = useEpicSetCloudChatVisibility();
  const pending = useChatSharingInFlight(epicId);
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const bot = args.mayManage
    ? hierarchyCloudChat(sharing, sharing.ownCloudChatByLocalId.get(args.botId))
    : null;
  const disabled = pending || !cloudAuthorized;
  const counts =
    bot === null
      ? NO_CHATS
      : botPrivacyCounts(bot.identity.chatId, sharing.ownCloudChatByCloudId);
  return {
    isPrivate: bot === null ? null : bot.visibility === "private",
    disabled,
    pending,
    becomingPrivate: counts.becomingPrivate,
    write: async (isPrivate) => {
      if (bot === null || disabled) return false;
      const note = isPrivate
        ? null
        : shareBotKeepsPrivateNote(counts.stayingPrivate);
      const landed = await setVisibility
        .mutateAsync({
          taskId: bot.identity.taskId,
          chatId: bot.identity.chatId,
          visibility: isPrivate ? "private" : "task",
        })
        .then(
          () => true,
          () => false,
        );
      if (landed && note !== null) toast(note);
      return landed;
    },
  };
}

/**
 * A bot's privacy entry in its row menu, which writes at once.
 *
 * Make private asks first when chats collaborators see now go private with the
 * bot, and says how many. Share with task does not ask, and says afterwards
 * how many chats made private on their own stay private. An open confirm
 * closes once the bot is private or no longer the person's to change.
 */
export function useBotPrivacy(args: {
  readonly epicId: string;
  readonly sharing: SidebarChatSharingValue;
  readonly botId: string;
  readonly botTitle: string;
  readonly mayManage: boolean;
  /** Called as the confirm is shown, and once focus is back on its opener. */
  readonly onConfirmPresent: () => void;
  readonly onConfirmFocusReturned: () => void;
}): BotPrivacy {
  const visibility = useBotVisibility(args);
  const { isPrivate, disabled, pending, becomingPrivate } = visibility;
  const [confirm, setConfirm] = useState<MakePrivateConfirm | null>(null);
  if (confirm !== null && confirm.open && isPrivate !== false) {
    setConfirm({ ...confirm, open: false });
  }
  const close = (): void => {
    setConfirm((current) =>
      current === null ? null : { ...current, open: false },
    );
  };
  const control: BotPrivacyControl | null =
    isPrivate === null
      ? null
      : {
          action: isPrivate ? "share" : "make-private",
          disabled,
          pending,
          select: (opener) => {
            if (disabled) return;
            if (isPrivate || countsAreEmpty(becomingPrivate)) {
              void visibility.write(!isPrivate);
              return;
            }
            setConfirm({
              open: true,
              botName: displayTitle(args.botTitle, "bot"),
              opener,
            });
          },
        };
  return {
    control,
    confirmOpen: confirm?.open === true,
    confirm:
      confirm === null ? null : (
        <ConfirmDestructiveDialog
          open={confirm.open}
          onOpenChange={(open) => {
            if (!open) close();
          }}
          returnFocusTo={confirm.opener}
          onPresent={args.onConfirmPresent}
          onFocusReturnComplete={() => {
            setConfirm((current) => (current?.open === true ? current : null));
            args.onConfirmFocusReturned();
          }}
          title={`Make ${confirm.botName} private?`}
          description={
            isPrivate === null
              ? null
              : makeBotPrivateDescription(becomingPrivate)
          }
          cascadeSummary={null}
          actionLabel="Make private"
          isPending={pending}
          blockedReason={null}
          onConfirm={() => {
            void visibility.write(true).then((landed) => {
              if (landed) close();
            });
          }}
        />
      ),
  };
}

/** The bot menu's Make private or Share with task; nothing without a control. */
export function botPrivacyMenuEntries(
  botId: string,
  control: BotPrivacyControl | null,
  opener: () => HTMLElement | null,
): ReadonlyArray<SidebarRowMenuEntry> {
  if (control === null) return [];
  const makePrivate = control.action === "make-private";
  return [
    {
      kind: "item",
      id: "bot-privacy",
      label: makePrivate ? "Make private" : "Share with task",
      icon: makePrivate ? (
        <EyeOff className="size-3.5" />
      ) : (
        <Users className="size-3.5" />
      ),
      disabled: control.disabled,
      disabledTooltip: null,
      variant: "default",
      testIds: {
        dropdown: `task-panel-bot-privacy-${botId}`,
        context: `task-panel-bot-context-privacy-${botId}`,
      },
      onSelect: () => {
        control.select(opener());
      },
    },
  ];
}

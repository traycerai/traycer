import { Info } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import type { CloudChatVisibility } from "@traycer/protocol/host/epic/cloud-chat";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import {
  useChatPrivacyHierarchyHost,
  useChatSharingDefaultSupported,
} from "@/hooks/epic/use-chat-sharing-support";
import { useEpicSetChatSharingDefault } from "@/hooks/epic/use-epic-chat-visibility-mutations";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useChatSharingInFlight } from "@/lib/chats/chat-sharing-inflight";
import {
  countOwnPrivateChats,
  deriveChatSharingDefaultOn,
} from "@/lib/chats/chat-sharing-ux";
import { cloudRowIsViewersOwn } from "@/lib/chats/unified-chat-list";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

const MY_AGENTS_HINT =
  "Collaborators can view and clone your agents, but never act in them. Turning this off makes all of your agents on this task private, including future ones. You can override per agent from its row menu.";

/** The hint where a private bot keeps its threads and workers private too. */
const MY_AGENTS_HIERARCHY_HINT =
  "Collaborators can view and clone your shared bots and threads, but never act in them. Turning this off makes your bots on this task private (including their threads and workers) and sets new bots private by default. You can override per bot or thread from its menu.";

type PendingDirection = CloudChatVisibility;

export function MyAgentsSharingSection(props: {
  readonly epicId: string;
}): ReactNode {
  const supported = useChatSharingDefaultSupported();
  if (!supported) return null;
  return <MyAgentsSharingSectionBody epicId={props.epicId} />;
}

function MyAgentsSharingSectionBody(props: {
  readonly epicId: string;
}): ReactNode {
  const sessionHostClient = useEpicSessionHostClient();
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: props.epicId,
    enabled: props.epicId.length > 0,
  });
  const setSharingDefault = useEpicSetChatSharingDefault();
  const sharingInFlight = useChatSharingInFlight(props.epicId);
  const [hintOpen, setHintOpen] = useState(false);
  const hintPressedByMouse = useRef(true);
  const [pendingDirection, setPendingDirection] =
    useState<PendingDirection | null>(null);

  const ownChats = useMemo(
    () => (cloudChats.data?.chats ?? []).filter(cloudRowIsViewersOwn),
    [cloudChats.data],
  );
  const hierarchyHost = useChatPrivacyHierarchyHost(sessionHostClient);
  const sharingDefault = cloudChats.data?.sharingDefault;
  const hint =
    hierarchyHost && sharingDefault !== undefined
      ? MY_AGENTS_HIERARCHY_HINT
      : MY_AGENTS_HINT;
  // The task's own default where the list states it; otherwise the rows are
  // the only evidence of it.
  const isOn =
    sharingDefault === undefined
      ? deriveChatSharingDefaultOn(ownChats)
      : sharingDefault === "task";
  const privateCount = countOwnPrivateChats(ownChats);
  const override = sharingDefaultOverride(
    sharingDefault,
    privateCount,
    ownChats.length - privateCount,
  );
  // The confirm copy counts the chats about to become visible, and the
  // mutation always sends `applyToExisting: true`. Until the list has
  // actually ANSWERED, that count is a guess of zero — the copy would claim
  // "future chats only" while the request exposes every existing private
  // chat. A loading, failed, or disabled list therefore keeps the switch
  // inert; `isSuccess` is the only state whose count is evidence.
  // `isSuccess` is also NOT permission: the list's last success is retained
  // across a demotion to `unverified`, and `epic.setChatSharingDefault` is a
  // cloud write sent through the session's local-host context, which does
  // not carry the renderer's verdict. So the switch follows the live verdict
  // as well, and the confirm re-reads it at dispatch.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const canArm = cloudChats.isSuccess && cloudAuthorized;

  const confirm = sharingDefaultConfirmCopy(pendingDirection, privateCount);

  return (
    <section
      className="flex flex-col border-b border-border/50 p-3 last:border-b-0"
      data-testid="epic-sharing-my-agents-section"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.5">
          <Label
            htmlFor="epic-sharing-my-agents-switch"
            className="truncate"
            variant="muted"
          >
            Share my agents
          </Label>
          <TooltipWrapper
            label={hint}
            side="top"
            sideOffset={undefined}
            align={undefined}
            open={hintOpen}
            onOpenChange={setHintOpen}
          >
            {/* The hint moved off the panel into this tooltip; the icon is the
                only discoverable trace of it, so it must be focusable. */}
            <button
              type="button"
              tabIndex={0}
              aria-label="About sharing my agents"
              className="shrink-0 cursor-default text-muted-foreground/70 outline-none focus-visible:text-foreground"
              data-testid="epic-sharing-my-agents-hint"
              // A finger has no hover to open the tooltip with, and a tap ends
              // in the click that closes it.
              onPointerDown={(event) => {
                hintPressedByMouse.current = event.pointerType === "mouse";
              }}
              onClick={(event) => {
                if (hintPressedByMouse.current) return;
                event.preventDefault();
                setHintOpen(true);
              }}
            >
              <Info className="size-3.5" />
            </button>
          </TooltipWrapper>
        </div>
        <Switch
          id="epic-sharing-my-agents-switch"
          checked={isOn}
          disabled={sharingInFlight || !canArm}
          onCheckedChange={(checked) => {
            if (sharingInFlight || !canArm) return;
            setPendingDirection(checked ? "task" : "private");
          }}
          data-testid="epic-sharing-my-agents-switch"
        />
      </div>
      <SharingDefaultOverrideRow
        override={override}
        disabled={sharingInFlight || !canArm}
        onApply={setPendingDirection}
      />
      <SharingDefaultConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !sharingInFlight) {
            setPendingDirection(null);
          }
        }}
        title={confirm?.title ?? ""}
        description={confirm?.description ?? ""}
        actionLabel={confirm?.actionLabel ?? ""}
        destructive={confirm?.destructive ?? false}
        isPending={sharingInFlight}
        confirmDisabled={!cloudChats.isSuccess}
        onConfirm={() => {
          if (
            pendingDirection === null ||
            sharingInFlight ||
            !cloudChats.isSuccess
          ) {
            return;
          }
          // The dialog may have been opened before a demotion.
          if (!authorizesCloudCapability(useAuthStore.getState().status)) {
            setPendingDirection(null);
            return;
          }
          setSharingDefault.mutate(
            {
              taskId: props.epicId,
              defaultVisibility: pendingDirection,
              applyToExisting: true,
            },
            {
              onSuccess: () => {
                setPendingDirection(null);
              },
            },
          );
        }}
      />
    </section>
  );
}

interface SharingDefaultOverride {
  readonly note: string;
  readonly actionLabel: string;
  readonly direction: PendingDirection;
}

function SharingDefaultOverrideRow(props: {
  readonly override: SharingDefaultOverride | null;
  readonly disabled: boolean;
  readonly onApply: (direction: PendingDirection) => void;
}): ReactNode {
  const { override } = props;
  if (override === null) return null;
  return (
    <div className="mt-1.5 flex items-center justify-between gap-3">
      <p className="min-w-0 text-ui-xs text-muted-foreground">
        {override.note}
      </p>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={props.disabled}
        onClick={() => {
          if (props.disabled) return;
          props.onApply(override.direction);
        }}
        data-testid="epic-sharing-my-agents-apply"
      >
        {override.actionLabel}
      </Button>
    </div>
  );
}

/**
 * Where the task's default is known and some of the person's agents differ
 * from it, the way to bring them all in line: the switch only changes the
 * default, so it cannot apply the value it already shows.
 */
function sharingDefaultOverride(
  sharingDefault: CloudChatVisibility | undefined,
  privateCount: number,
  sharedCount: number,
): SharingDefaultOverride | null {
  if (sharingDefault === undefined) return null;
  const differing = sharingDefault === "task" ? privateCount : sharedCount;
  if (differing === 0) return null;
  const agents =
    differing === 1
      ? "1 of your agents is"
      : `${String(differing)} of your agents are`;
  return sharingDefault === "task"
    ? {
        note: `${agents} private.`,
        actionLabel: "Share all",
        direction: "task",
      }
    : {
        note: `${agents} shared.`,
        actionLabel: "Make all private",
        direction: "private",
      };
}

function sharingDefaultConfirmCopy(
  direction: PendingDirection | null,
  privateCount: number,
): {
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly destructive: boolean;
} | null {
  if (direction === null) return null;
  if (direction === "task") {
    return {
      title: "Share your agents with this task?",
      description: shareConfirmDescription(privateCount),
      actionLabel: "Share",
      destructive: false,
    };
  }
  return {
    title: "Make your agents private?",
    description:
      "This makes all of your agents on this task private, including future ones.",
    actionLabel: "Make private",
    destructive: true,
  };
}

function shareConfirmDescription(privateCount: number): string {
  if (privateCount === 0) {
    return "Collaborators will be able to view and clone future agents you create on this task, but never act in them.";
  }
  const noun = privateCount === 1 ? "agent" : "agents";
  return `Collaborators will be able to view and clone ${String(privateCount)} of your ${noun}, but never act in them.`;
}

function SharingDefaultConfirmDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly destructive: boolean;
  readonly isPending: boolean;
  readonly confirmDisabled: boolean;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.isPending ? undefined : props.onOpenChange}
    >
      <DialogContent
        layout="banded"
        showCloseButton={false}
        className="flex w-[min(92vw,28rem)] flex-col overflow-hidden sm:max-w-md"
        data-testid="epic-sharing-my-agents-confirm"
      >
        <div className="min-w-0 shrink-0 p-5">
          <DialogTitle className="wrap-anywhere">{props.title}</DialogTitle>
        </div>
        <div className="min-h-0 min-w-0 overflow-y-auto px-5 pb-5">
          <DialogDescription className="wrap-anywhere">
            {props.description}
          </DialogDescription>
        </div>
        <div className="flex shrink-0 justify-end gap-2 border-t border-border/60 bg-foreground/3 px-5 py-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.isPending}
            onClick={() => {
              props.onOpenChange(false);
            }}
            data-testid="epic-sharing-my-agents-confirm-cancel"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={props.destructive ? "destructive" : "default"}
            size="sm"
            disabled={props.isPending || props.confirmDisabled}
            onClick={props.onConfirm}
            data-testid="epic-sharing-my-agents-confirm-action"
          >
            {props.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            {props.actionLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

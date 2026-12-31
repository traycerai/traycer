import type { ReactNode } from "react";
import { ArrowRight, Check, ListTree, type LucideIcon } from "lucide-react";
import { useNavigate, type UseNavigateResult } from "@tanstack/react-router";
import { startNewTask } from "@/components/task-bots/new-conversation-actions";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import { getSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import { resolvePlatformBaseUrl } from "@/lib/auth/platform-base-url";
import { useOpenLink, type OpenLink } from "@/lib/links/open-link";
import { cn } from "@/lib/utils";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import {
  accountUserId,
  signedInUserId,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { openHostPage } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import {
  activePendingMoveForHost,
  hasActiveMoveForHost,
  progressTargetFromPendingMove,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import type { MoveSheetTarget } from "@/stores/settings/move-sheet-store";
import { openMoveDialog } from "@/stores/settings/one-plan-move-store";
import { useThisComputer } from "@/components/settings/move/this-computer";
import {
  useThisComputersMove,
  type ThisComputersMove,
} from "@/components/settings/move/use-this-computers-move";
import { type GettingStartedEntry } from "@/components/onboarding/getting-started-checklist";
import { GETTING_STARTED } from "@/components/settings/panels/getting-started-settings.definitions";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import "@/components/settings/panels/getting-started-settings.css";

export function GettingStartedCards(props: {
  readonly entries: readonly GettingStartedEntry[];
  /** A card that is not a step, after the steps. */
  readonly children?: ReactNode;
}) {
  const navigate = useNavigate();
  const openLink = useOpenLink();
  const setPick = useSettingsEnvironmentPickStore((state) => state.setPick);
  // The computer the move card offers to move, and the one its dialog is for.
  const computer = useThisComputer();
  const hasMoveCard = props.entries.some((entry) => entry.card.id === "move");
  const thisComputersMove = useThisComputersMove(computer, hasMoveCard);
  const moveTarget =
    computer.hostId === null
      ? null
      : { hostId: computer.hostId, hostName: computer.hostName };
  const signInUrl = useRunnerHostOrNull()?.signInUrl;
  const downloadUrl = `${resolvePlatformBaseUrl(signInUrl === undefined || signInUrl.length === 0 ? "https://traycer.ai/sign-in" : signInUrl)}/download`;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
      {props.entries.map((entry) => (
        <GettingStartedCardButton
          key={entry.card.id}
          entry={entry}
          onOpen={(event) => {
            openGettingStartedCard(entry, {
              navigate,
              openLink,
              setPick,
              moveTarget,
              thisComputersMove,
              downloadUrl,
              event,
            });
          }}
        />
      ))}
      {props.children}
    </div>
  );
}

/** Opens the example of what changed in old tasks. It is no step. */
export function MigrationLessonCard(props: {
  readonly onOpen: (card: HTMLElement) => void;
}) {
  return (
    <GettingStartedCardButton
      entry={{
        card: {
          id: "lesson",
          icon: ListTree,
          row: GETTING_STARTED.definitions.lesson,
        },
        presentation: { done: false, status: null, action: "Show me" },
      }}
      onOpen={(event) => {
        props.onOpen(event.currentTarget);
      }}
    />
  );
}

function openGettingStartedCard(
  entry: GettingStartedEntry,
  ctx: {
    readonly navigate: UseNavigateResult<string>;
    readonly openLink: OpenLink;
    readonly setPick: (pick: EnvironmentPick | null) => void;
    /** `null` on a shell with no computer of its own to move. */
    readonly moveTarget: MoveSheetTarget | null;
    readonly thisComputersMove: ThisComputersMove;
    readonly downloadUrl: string;
    readonly event: {
      readonly altKey: boolean;
      readonly ctrlKey: boolean;
      readonly metaKey: boolean;
      readonly shiftKey: boolean;
      readonly button: number;
    };
  },
): void {
  // The provider and secret steps read this window's own machine, so their
  // cards open its configuration (the default row) whatever was picked.
  switch (entry.card.id) {
    case "provider":
      ctx.setPick(null);
      navigateToSettingsSection("providers");
      return;
    case "task":
      startNewTask({ replace: false });
      return;
    case "secret":
      ctx.setPick(null);
      navigateToSettingsSection("secrets");
      return;
    case "move":
      if (ctx.moveTarget !== null) {
        openMoveCardTarget(ctx.moveTarget.hostId, ctx.thisComputersMove);
      }
      return;
    case "install":
      void (async () => {
        try {
          await ctx.openLink(ctx.downloadUrl, "app", ctx.event);
        } catch (error) {
          ignoreError(error);
        }
      })();
      return;
    case "credits": {
      if (entry.creditsPayer === undefined) return;
      const credits = {
        userId: accountUserId(useAuthStore.getState()),
        payer: entry.creditsPayer,
      };
      const api = getSystemTabModalApi();
      if (api === null) return;
      if (api.isOverlayActive("settings")) {
        useSettingsScopeStore.setState({ credits });
        api.setSection("credits");
        return;
      }
      api.openSettings({
        section: "credits",
        resetToGeneral: false,
        tab: null,
        draft: null,
        hostId: null,
        credits,
        onRejected: () => {
          if (useSettingsScopeStore.getState().credits === credits)
            useSettingsScopeStore.setState({ credits: null });
        },
      });
      return;
    }
  }
}

function openMoveCardTarget(
  hostId: string,
  thisComputersMove: ThisComputersMove,
): void {
  const progress = useMoveProgressDialogStore.getState();
  const picks = useSettingsEnvironmentPickStore.getState();
  const userId = signedInUserId(useAuthStore.getState());
  const pending = activePendingMoveForHost(picks, hostId, userId);
  if (pending !== null) {
    progress.openDialog(progressTargetFromPendingMove(pending));
    return;
  }
  if (progress.target !== null && progress.target.hostId === hostId) {
    progress.openDialog(progress.target);
    return;
  }
  if (
    thisComputersMove === "moving" ||
    hasActiveMoveForHost(picks, hostId, userId)
  ) {
    openHostPage({
      hostId,
      tab: "overview",
      returnTo: null,
    });
    return;
  }
  openMoveDialog({
    hostId,
    from: "local",
    to: { kind: "personal" },
  });
}

function GettingStartedCardButton(props: {
  readonly entry: {
    readonly card: {
      readonly id: string;
      readonly icon: LucideIcon;
      readonly row: SettingsRowDefinition;
    };
    readonly presentation: {
      readonly done: boolean;
      /** `null` on a card that is no step: it is never done or open. */
      readonly status: string | null;
      readonly action: string;
    };
  };
  readonly onOpen: (event: {
    readonly altKey: boolean;
    readonly ctrlKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
    readonly button: number;
    readonly currentTarget: HTMLElement;
  }) => void;
}) {
  const { card, presentation } = props.entry;
  const { done, status, action } = presentation;
  const label = card.row.label;
  const description = card.row.description ?? "";
  return (
    <button
      type="button"
      data-settings-anchor={card.row.anchor ?? undefined}
      data-testid={`getting-started-card-${card.id}`}
      onClick={props.onOpen}
      aria-label={status === null ? label : `${label}, ${status}`}
      className={cn(
        "settings-setup-card group flex min-w-0 flex-col items-start overflow-hidden rounded-xl border border-border/60 bg-card/40 text-left transition-[background-color,border-color] duration-150 hover:border-border hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
        "p-5",
        done && "border-primary/20",
      )}
    >
      <div className="mb-6 flex w-full items-center justify-between gap-2">
        <card.icon
          className="size-5 text-muted-foreground"
          aria-hidden="true"
        />
        <span
          className={cn(
            "flex items-center gap-1.5 text-ui-xs",
            done ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {done ? (
            <Check
              className="size-3.5 text-[var(--term-ansi-green)]"
              aria-hidden="true"
            />
          ) : null}
          {status}
        </span>
      </div>
      <h2 className="text-ui-sm font-medium">{label}</h2>
      <p className="mt-1 text-ui-sm leading-relaxed text-muted-foreground">
        {description}
      </p>
      <span className="mt-auto flex w-full items-center justify-between gap-2 pt-7 text-ui-xs text-muted-foreground">
        {action}
        <ArrowRight className="size-3.5" aria-hidden="true" />
      </span>
    </button>
  );
}

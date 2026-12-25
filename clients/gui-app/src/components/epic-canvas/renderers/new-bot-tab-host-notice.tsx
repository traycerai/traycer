import type { ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import { useMessageSandboxOnItsWay } from "@/components/composer/use-pending-sandbox-placement";
import {
  StartSandboxAction,
  type ComposerSandboxPlacement,
} from "@/components/host/computer-needed-actions";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import { findHostOption } from "@/components/settings/host-scope/host-scope-model";
import { Button } from "@/components/ui/button";
import {
  newBotTabHostHint,
  type NewBotTabHost,
} from "@/hooks/host/use-new-bot-tab-host";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import type { HandoffOwnerWatch } from "@/stores/composer/staged-sandbox-store";
import { subscribeSurfaceHostSelection } from "@/stores/host/surface-host-selection-store";
import {
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

/**
 * Ends the placement of a sandbox started for this draft once the draft is
 * gone or sent, or the person picked its host (`announceSurfaceHostPick` with
 * the draft's id).
 */
function watchDraft(draftId: string): HandoffOwnerWatch {
  return (onGone) => {
    const stopPick = subscribeSurfaceHostSelection(draftId, onGone);
    const stopDraft = useChatDrafts.subscribe((drafts) => {
      const draft = drafts.get(draftId);
      if (draft === undefined || draft.submission !== null) onGone();
    });
    return () => {
      stopPick();
      stopDraft();
    };
  };
}

/**
 * Over a New bot tab's box: a sandbox to start instead of the computer it is
 * on, or, while its host cannot take the bot, what the person can do about
 * it. A tab that still follows the rule says nothing while it waits, since it
 * moves by itself.
 */
export function NewBotTabHostNotice(props: {
  readonly draft: ChatDraft;
  /** `null` for a thread, which has nothing to say here. */
  readonly rule: NewBotTabHost | null;
  readonly hostId: string;
  readonly follows: boolean;
  /** Dispatch cannot give the bot to `hostId`. */
  readonly unavailable: boolean;
  readonly onPick: (hostId: string) => void;
  readonly onSandboxReady: (hostId: string) => void;
}): ReactNode {
  const { draft, rule, hostId, follows, unavailable, onPick } = props;
  const sandboxOnItsWay = useMessageSandboxOnItsWay(draft.epicId);
  const canEditTask = isEditableRole(useEpicPermissionRole());
  if (rule === null || draft.submission !== null) return null;
  const host = findHostOption(rule.hosts, hostId);
  const placement: ComposerSandboxPlacement = {
    epicId: draft.epicId,
    draftId: draft.id,
    surfaceKey: draft.id,
    place: props.onSandboxReady,
    watchPlacement: watchDraft(draft.id),
    releaseNamedHostOnConnect: null,
    afterSandboxReady: null,
  };
  if (!unavailable)
    return host?.sandbox === null && canEditTask && !sandboxOnItsWay ? (
      <StartSandboxAction placement={placement} />
    ) : null;
  const actions = <PoolComposerActions {...placement} />;
  if (hostId === POOL_HOST_ID)
    return rule.answer.none && rule.hostsKnown && !sandboxOnItsWay
      ? actions
      : null;
  if (follows) return null;
  if (host === null || !isSleepingSandboxPick(host))
    return <div role="status">{newBotTabHostHint(rule.hosts, hostId)}</div>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        onClick={() => {
          onPick(host.hostId);
          wakeSandboxOnPick(host, null);
        }}
      >
        Wake {host.name}
      </Button>
      {actions}
    </div>
  );
}

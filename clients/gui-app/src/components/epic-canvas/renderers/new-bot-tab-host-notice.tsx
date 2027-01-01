import type { ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import { useMessageSandboxOnItsWay } from "@/components/composer/use-pending-sandbox-placement";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import { findHostOption } from "@/components/settings/host-scope/host-scope-model";
import { Button } from "@/components/ui/button";
import {
  newBotTabHostHint,
  type NewBotTabHost,
} from "@/hooks/host/use-new-bot-tab-host";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import { namedTraycerAccount } from "@/lib/traycer-accounts/traycer-accounts";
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
 * Over a New bot tab's box while its host cannot take the bot: what the
 * person can do about it. A tab that still follows the rule says nothing
 * while it waits, since it moves by itself.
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
  if (rule === null || !unavailable || draft.submission !== null) return null;
  if (hostId === POOL_HOST_ID)
    return rule.answer.none && rule.hostsKnown && !sandboxOnItsWay ? (
      <PoolComposerActions
        epicId={draft.epicId}
        draftId={draft.id}
        surfaceKey={draft.id}
        chatAccount={namedTraycerAccount(draft.settings)}
        place={props.onSandboxReady}
        watchPlacement={watchDraft(draft.id)}
        releaseNamedHostOnConnect={null}
        afterSandboxReady={null}
      />
    ) : null;
  if (follows) return null;
  const host = findHostOption(rule.hosts, hostId);
  if (host === null || !isSleepingSandboxPick(host))
    return <div role="status">{newBotTabHostHint(rule.hosts, hostId)}</div>;
  return (
    <Button
      type="button"
      className="self-start"
      onClick={() => {
        onPick(host.hostId);
        wakeSandboxOnPick(host, null);
      }}
    >
      Wake {host.name}
    </Button>
  );
}

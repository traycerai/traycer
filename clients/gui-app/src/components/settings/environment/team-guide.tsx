import { useState, type ReactNode } from "react";
import type { EnvironmentConfigurationGuideGetResponseV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import { AgentSelectionGuideEditorSurface } from "@/components/agent-selection-guide-editor-surface";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import {
  useHostMethodSupport,
  useHostSupportsMethod,
} from "@/hooks/host/use-host-supports-method";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import {
  useConfigurationGuideQuery,
  useConfigurationGuideMutations,
  type GuideTarget,
} from "@/hooks/environment/team/use-guide-query";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import {
  useCanEditConfiguration,
  useConfigurationEnvironmentId,
  useConfigurationIsPersonal,
} from "./configuration-source";
import { ConfigurationWriteFeedback } from "./configuration-write-feedback";
import {
  typedWriteIssue,
  type ConfigurationWriteIssue,
} from "./configuration-write-issue";
import { useConfigurationName } from "./team-pick-label";
import { TeamContentNeedsHost } from "./team-content-needs-host";
import { TeamViewingHostPicker } from "./team-viewing-host-picker";
import { ConfigurationReadFailed } from "./team-read-failed";

export function TeamGuide(): ReactNode {
  const scope = useTeamViewingHost();
  const viewerId = useCloudChatViewerId();
  const environmentId = useConfigurationEnvironmentId();
  const name = useConfigurationName();
  const [picking, setPicking] = useState(false);
  const hostId = scope.viewingHost?.hostId ?? null;
  const supported = useHostMethodSupport(
    hostId,
    "environment.configuration.guide.get",
  );
  const needsHost = (
    <TeamContentNeedsHost
      content="guide"
      teamName={name}
      onPickHost={() => setPicking(true)}
    />
  );
  return (
    <section className="flex h-full min-h-0 flex-col gap-3 p-5">
      <TeamViewingHostPicker
        open={picking}
        onOpenChange={setPicking}
        configurationName={name}
      />
      {scope.client === null ||
      environmentId === null ||
      supported === false ? (
        needsHost
      ) : (
        <GuideOnHost
          key={JSON.stringify([viewerId, environmentId, hostId])}
          target={{ client: scope.client, environmentId, viewerId }}
          needsHost={needsHost}
        />
      )}
    </section>
  );
}

type GuideVersion = {
  readonly text: string;
  readonly revision: string;
};

type GuideDraft = {
  readonly base: GuideVersion;
  readonly value: string;
  // Set confirms the text but only Get supplies its opaque revision.
  readonly saved: string | null;
};

function guideVersion(
  data: EnvironmentConfigurationGuideGetResponseV11 | undefined,
): GuideVersion | null {
  if (data?.outcome === "ok") return data;
  if (data?.outcome === "unset") return { text: "", revision: data.revision };
  return null;
}

function useGuideDraft(current: GuideVersion | null) {
  const [draft, setDraft] = useState<GuideDraft | null>(null);
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const [resetCount, setResetCount] = useState(0);

  // A poll leaves a dirty editor and its compare-and-set intact. After Save,
  // advance new typing only onto the revision of the text we actually sent.
  if (draft !== null && draft.saved !== null && current !== null) {
    if (current.text === draft.saved) {
      setDraft(
        draft.value === draft.saved
          ? null
          : {
              base: current,
              value: draft.value,
              saved: null,
            },
      );
    } else if (current.revision !== draft.base.revision) {
      // Another save won before our readback. Keep any newer typing recoverable.
      if (draft.value === draft.saved) setDraft(null);
      else {
        setDraft({ ...draft, saved: null });
        setIssue({ kind: "conflict", changedBy: null });
      }
    }
  }
  return {
    draft,
    setDraft,
    issue,
    setIssue,
    resetCount,
    reset: () => {
      setDraft(null);
      setResetCount((count) => count + 1);
    },
  };
}

function GuideOnHost({
  target,
  needsHost,
}: {
  readonly target: GuideTarget;
  readonly needsHost: ReactNode;
}): ReactNode {
  const query = useConfigurationGuideQuery(target);
  const read = useBoundedRead(query);
  const canEdit = useCanEditConfiguration();
  const writable = useHostSupportsMethod(
    target.client.getActiveHostId(),
    "environment.configuration.guide.set",
  );
  const data = environmentReadData(query);
  const current = guideVersion(data);
  const edit = useGuideDraft(current);
  if (data?.outcome === "not_served") return needsHost;
  const failure = read.failed ? (
    <ConfigurationReadFailed page="selection guide" onRetry={read.retry} />
  ) : null;
  if (current === null)
    return (
      failure ?? <SettingsPageLoading>Loading agents…</SettingsPageLoading>
    );
  const editable = canEdit && writable;
  let body: ReactNode;
  if (data?.outcome === "unset" && (!editable || edit.draft === null)) {
    body = (
      <TeamGuideUnset
        onWrite={
          editable
            ? () =>
                edit.setDraft({
                  base: current,
                  value: "",
                  saved: null,
                })
            : null
        }
      />
    );
  } else if (editable) {
    body = (
      <TeamGuideEditor
        key={edit.resetCount}
        target={target}
        version={current}
        draft={edit.draft}
        showWinner={
          edit.issue?.kind === "conflict" &&
          edit.draft !== null &&
          edit.draft.base.revision !== current.revision
        }
        onDraft={edit.setDraft}
        onIssue={edit.setIssue}
        onReset={edit.reset}
      />
    );
  } else {
    body = (
      <MarkdownEditPreview
        value={current.text}
        onChange={() => {}}
        readOnly
        placeholder={undefined}
        ariaLabel="Agent selection guide"
        testId="team-guide-read-only"
        showPreview={false}
      />
    );
  }
  return (
    <>
      <ConfigurationWriteFeedback issue={edit.issue} />
      {failure}
      {body}
    </>
  );
}

/**
 * A configuration without a saved guide: its agents get the default
 * until someone saves one. `onWrite` is null for a reader who cannot edit.
 */
function TeamGuideUnset(props: {
  readonly onWrite: (() => void) | null;
}): ReactNode {
  const name = useConfigurationName();
  return (
    <p
      role="status"
      className="flex flex-wrap items-baseline gap-x-1 text-ui-sm text-muted-foreground"
    >
      {`${name}'s agents use the default selection guide until someone saves one.`}
      {props.onWrite === null ? null : (
        <Button
          type="button"
          variant="link"
          size="inline"
          onClick={props.onWrite}
        >
          Write one
        </Button>
      )}
    </p>
  );
}

function canSaveGuide(draft: GuideDraft | null, showWinner: boolean): boolean {
  return (
    !showWinner &&
    draft !== null &&
    draft.saved === null &&
    draft.value !== draft.base.text
  );
}

function TeamGuideEditor(props: {
  readonly target: GuideTarget;
  readonly version: GuideVersion;
  readonly draft: GuideDraft | null;
  readonly showWinner: boolean;
  readonly onDraft: (draft: GuideDraft | null) => void;
  readonly onReset: () => void;
  /** A save's or a reset's answer: a lost compare-and-set, or not saved. */
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { target, version, draft, showWinner } = props;
  const personal = useConfigurationIsPersonal();
  const teamName = useConfigurationName();
  const { set, reset } = useConfigurationGuideMutations(target);
  const canReset = useHostSupportsMethod(
    target.client.getActiveHostId(),
    "environment.configuration.guide.reset",
  );
  const base = draft?.base ?? version;
  const value = showWinner ? version.text : (draft?.value ?? version.text);
  const busy = set.isPending || reset.isPending;
  const setValue = (text: string): void => {
    props.onDraft(
      text === base.text && draft?.saved === null
        ? null
        : {
            base,
            value: text,
            saved: draft?.saved ?? null,
          },
    );
  };
  const [confirm, setConfirm] = useState(false);
  const showResetConfirmation = confirm && canReset;
  const save = (): void => {
    set.mutate(
      {
        environmentId: target.environmentId,
        text: value,
        revision: base.revision,
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "set") {
            props.onDraft({ base, value, saved: value });
          }
          props.onIssue(typedWriteIssue(result, "Couldn't save the guide."));
        },
      },
    );
  };
  return (
    <>
      {showWinner ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ui-sm">Showing the saved guide.</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => props.onIssue(null)}
          >
            Restore my draft
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              props.onDraft(null);
              props.onIssue(null);
            }}
          >
            Use saved guide
          </Button>
        </div>
      ) : null}
      <AgentSelectionGuideEditorSurface
        titleId="team-guide-heading"
        value={value}
        onValueChange={setValue}
        onBlur={null}
        disabled={busy || showWinner}
        placeholder={undefined}
        ariaLabel="Agent selection guide"
        testId="team-guide-input"
        editorClassName="flex-1"
        className="h-full"
        revertDisabled={!canReset || busy}
        onRevert={() => setConfirm(true)}
        revertTestId="team-guide-revert"
        status={
          <Button
            type="button"
            size="sm"
            disabled={busy || !canSaveGuide(draft, showWinner)}
            onClick={save}
          >
            Save{set.isPending ? <MutedAgentSpinner /> : null}
          </Button>
        }
      />
      <ConfirmDestructiveDialog
        open={showResetConfirmation}
        onOpenChange={setConfirm}
        title="Reset to default instructions?"
        description={
          personal
            ? "This replaces your selection guide with the default on every computer and sandbox running Personal. Your changes to it are lost."
            : `This replaces ${teamName}'s selection guide with the default for every member. Changes anyone made to it are lost.`
        }
        cascadeSummary={null}
        actionLabel="Reset to default"
        isPending={reset.isPending}
        blockedReason={null}
        onConfirm={() => {
          if (canReset)
            reset.mutate(
              { environmentId: target.environmentId },
              {
                onSuccess: (result) => {
                  setConfirm(false);
                  if (result.outcome === "reset") props.onReset();
                  props.onIssue(
                    typedWriteIssue(result, "Couldn't reset the guide."),
                  );
                },
              },
            );
        }}
      />
    </>
  );
}

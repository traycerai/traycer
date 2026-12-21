import { useState, type ReactNode } from "react";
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
  const [writing, setWriting] = useState(false);
  const [issue, setIssue] = useState<ConfigurationWriteIssue>(null);
  const data = environmentReadData(query);
  const editable = canEdit && writable;
  let body: ReactNode = (
    <SettingsPageLoading>Loading agents…</SettingsPageLoading>
  );
  if (data?.outcome === "not_served") body = needsHost;
  else if (read.failed && data === undefined)
    body = (
      <ConfigurationReadFailed page="selection guide" onRetry={read.retry} />
    );
  else if (data?.outcome === "unset")
    body =
      writing && editable ? (
        <TeamGuideEditor
          key={`unset:${data.revision}`}
          target={target}
          text=""
          revision={data.revision}
          onIssue={setIssue}
        />
      ) : (
        <TeamGuideUnset onWrite={editable ? () => setWriting(true) : null} />
      );
  else if (data?.outcome === "ok") {
    body = editable ? (
      <TeamGuideEditor
        key={data.revision}
        target={target}
        text={data.text}
        revision={data.revision}
        onIssue={setIssue}
      />
    ) : (
      <MarkdownEditPreview
        value={data.text}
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
      <ConfigurationWriteFeedback issue={issue} />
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

function TeamGuideEditor(props: {
  readonly target: GuideTarget;
  readonly text: string;
  readonly revision: string;
  /** A save's or a reset's answer: a lost compare-and-set, or not saved. */
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { target } = props;
  const personal = useConfigurationIsPersonal();
  const teamName = useConfigurationName();
  const { set, reset } = useConfigurationGuideMutations(target);
  const canReset = useHostSupportsMethod(
    target.client.getActiveHostId(),
    "environment.configuration.guide.reset",
  );
  const [value, setValue] = useState(props.text);
  const [confirm, setConfirm] = useState(false);
  const showResetConfirmation = confirm && canReset;
  const save = (): void => {
    set.mutate(
      {
        environmentId: target.environmentId,
        text: value,
        revision: props.revision,
      },
      {
        onSuccess: (result) =>
          props.onIssue(typedWriteIssue(result, "Couldn't save the guide.")),
      },
    );
  };
  return (
    <>
      <AgentSelectionGuideEditorSurface
        titleId="team-guide-heading"
        value={value}
        onValueChange={setValue}
        onBlur={null}
        disabled={set.isPending || reset.isPending}
        placeholder={undefined}
        ariaLabel="Agent selection guide"
        testId="team-guide-input"
        editorClassName="flex-1"
        className="h-full"
        revertDisabled={!canReset || set.isPending || reset.isPending}
        onRevert={() => setConfirm(true)}
        revertTestId="team-guide-revert"
        status={
          <Button
            type="button"
            size="sm"
            disabled={value === props.text || set.isPending || reset.isPending}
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

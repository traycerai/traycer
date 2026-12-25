import { useEffect, useState, type ReactNode } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { EnvironmentConfigurationGuideGetResponseV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import { AgentSelectionGuideEditorSurface } from "@/components/agent-selection-guide-editor-surface";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { useMarkdownEditorBesideRead } from "@/components/markdown-editor-lazy";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useWriteSlot } from "@/hooks/use-write-slot";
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
  useGuideWriteAndRead,
  type GuideWrite,
  type GuideTarget,
} from "@/hooks/environment/team/use-guide-query";
import { useConfigurationReadClient } from "@/hooks/environment/team/use-configuration-read-client";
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
  const { holder, take } = useWriteSlot<GuideAction>();
  const [edits, setEdits] = useState<ReadonlyMap<string, GuideEdit>>(
    () => new Map(),
  );
  const writeAndRead = useGuideWriteAndRead();
  const update = (key: string, edit: GuideEdit): void =>
    setEdits((previous) => new Map(previous).set(key, edit));
  const scope = useTeamViewingHost();
  const viewerId = useCloudChatViewerId();
  const environmentId = useConfigurationEnvironmentId();
  const run = (key: string, action: GuideAction, write: GuideWrite): void => {
    if (environmentId === null) return;
    const release = take(action);
    if (release === null) return;
    const edit = edits.get(key) ?? emptyEdit;
    const failed =
      action === "save"
        ? "Couldn't save the guide."
        : "Couldn't reset the guide.";
    void writeAndRead(key, environmentId, write)
      .then(({ answer, guide }) => {
        const issue =
          answer === null
            ? { kind: "refused" as const, line: failed }
            : typedWriteIssue(answer, failed);
        const reset = answer?.outcome === "reset";
        update(key, {
          draft:
            reset || edit.draft?.value === guideVersion(guide)?.text
              ? null
              : edit.draft,
          issue,
          resetCount: reset ? edit.resetCount + 1 : edit.resetCount,
        });
      })
      .finally(release);
  };
  const name = useConfigurationName();
  const [picking, setPicking] = useState(false);
  // Traycer cloud answers for the guide; in a build without it, the picked host.
  const client = useConfigurationReadClient();
  const hostId = client.getActiveHostId();
  const fromCloud = hostId === POOL_HOST_ID;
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
      {fromCloud ? null : (
        <TeamViewingHostPicker
          open={picking}
          onOpenChange={setPicking}
          configurationName={name}
        />
      )}
      {(!fromCloud && scope.client === null) ||
      environmentId === null ||
      supported === false ? (
        needsHost
      ) : (
        <GuideOnHost
          key={JSON.stringify([viewerId, environmentId, hostId])}
          target={{ client, environmentId, viewerId }}
          page={{ edits, holder, update, run }}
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
};

function guideVersion(
  data: EnvironmentConfigurationGuideGetResponseV11 | undefined,
): GuideVersion | null {
  if (data?.outcome === "ok") return data;
  if (data?.outcome === "unset") return { text: "", revision: data.revision };
  return null;
}

type GuideEdit = {
  readonly draft: GuideDraft | null;
  readonly issue: ConfigurationWriteIssue;
  readonly resetCount: number;
};

type GuideAction = "save" | "reset";
type GuidePage = {
  readonly edits: ReadonlyMap<string, GuideEdit>;
  readonly holder: GuideAction | null;
  readonly update: (key: string, edit: GuideEdit) => void;
  readonly run: (key: string, action: GuideAction, write: GuideWrite) => void;
};

const emptyEdit: GuideEdit = { draft: null, issue: null, resetCount: 0 };

function GuideFeedback({
  issue,
}: {
  readonly issue: ConfigurationWriteIssue;
}): ReactNode {
  return issue?.kind === "conflict" ? (
    <p role="status" className="text-ui-xs text-warning-foreground">
      The guide changed since you started editing
    </p>
  ) : (
    <ConfigurationWriteFeedback issue={issue} />
  );
}

function GuideOnHost({
  target,
  needsHost,
  page,
}: {
  readonly target: GuideTarget;
  readonly needsHost: ReactNode;
  readonly page: GuidePage;
}): ReactNode {
  useMarkdownEditorBesideRead(true);
  const query = useConfigurationGuideQuery(target);
  const read = useBoundedRead(query);
  const canEdit = useCanEditConfiguration();
  const writable = useHostSupportsMethod(
    target.client.getActiveHostId(),
    "environment.configuration.guide.set",
  );
  const data = environmentReadData(query);
  const current = guideVersion(data);
  const key = query.entryHash;
  const edit = page.edits.get(key) ?? emptyEdit;
  // A retry or reconnect may be the first read to confirm a saved draft.
  // Retire it before a later peer revision can expose its old base again.
  useEffect(() => {
    if (
      page.holder === null &&
      data?.outcome === "ok" &&
      edit.draft?.value === data.text
    )
      page.update(key, { ...edit, draft: null, issue: null });
  }, [data, edit, key, page]);
  const setDraft = (draft: GuideDraft | null): void => {
    if (page.holder === null) page.update(key, { ...edit, draft, issue: null });
  };
  if (data?.outcome === "not_served") return needsHost;
  const failure = read.failed ? (
    <ConfigurationReadFailed page="selection guide" onRetry={read.retry} />
  ) : null;
  const feedback = <GuideFeedback issue={edit.issue} />;
  if (current === null)
    return (
      <>
        {feedback}
        {failure ?? <SettingsPageLoading>Loading agents…</SettingsPageLoading>}
      </>
    );
  const editable = canEdit && writable;
  let body: ReactNode;
  if (data?.outcome === "unset" && (!editable || edit.draft === null)) {
    body = (
      <TeamGuideUnset
        onWrite={
          editable && page.holder === null
            ? () =>
                setDraft({
                  base: current,
                  value: "",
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
        conflict={edit.issue?.kind === "conflict"}
        holder={page.holder}
        onWrite={(action, write) => page.run(key, action, write)}
        onDraft={setDraft}
      />
    );
  } else {
    body = (
      <MarkdownEditPreview
        value={current.text}
        onChange={() => {}}
        language="markdown"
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
      {feedback}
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
  return draft !== null && !showWinner;
}

function TeamGuideEditor(props: {
  readonly target: GuideTarget;
  readonly version: GuideVersion;
  readonly draft: GuideDraft | null;
  readonly conflict: boolean;
  readonly holder: GuideAction | null;
  readonly onWrite: (action: GuideAction, write: GuideWrite) => void;
  readonly onDraft: (draft: GuideDraft | null) => void;
}): ReactNode {
  const { target, version, holder } = props;
  const personal = useConfigurationIsPersonal();
  const teamName = useConfigurationName();
  const { set, reset } = useConfigurationGuideMutations(target);
  const canReset = useHostSupportsMethod(
    target.client.getActiveHostId(),
    "environment.configuration.guide.reset",
  );
  const draft = props.draft?.value === version.text ? null : props.draft;
  const showWinner = props.conflict && draft !== null;
  const base = draft?.base ?? version;
  const value = showWinner ? version.text : (draft?.value ?? version.text);
  const busy = holder !== null;
  const setValue = (text: string): void => {
    if (!busy && !showWinner)
      props.onDraft(text === base.text ? null : { base, value: text });
  };
  const [confirm, setConfirm] = useState(false);
  const showResetConfirmation = confirm && canReset;
  const save = (): void => {
    if (draft === null || showWinner) return;
    props.onWrite("save", (signal) =>
      set.mutateAsync({
        text: draft.value,
        revision: draft.base.revision,
        signal,
      }),
    );
  };
  return (
    <>
      {showWinner ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-ui-sm">Showing the current guide</span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => props.onDraft({ base: version, value: draft.value })}
          >
            Restore my draft
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => props.onDraft(null)}
          >
            Use current guide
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
            Save{busy ? <MutedAgentSpinner /> : null}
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
        isPending={holder === "reset"}
        blockedReason={null}
        onConfirm={() => {
          if (!canReset || busy) return;
          setConfirm(false);
          props.onWrite("reset", (signal) => reset.mutateAsync(signal));
        }}
      />
    </>
  );
}

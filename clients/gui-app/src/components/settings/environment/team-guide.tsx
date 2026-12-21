import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { EnvironmentConfigurationGuideGetResponseV11 } from "@traycer/protocol/host/environment/configuration-contracts";
import { AgentSelectionGuideEditorSurface } from "@/components/agent-selection-guide-editor-surface";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { hostQueryKeys } from "@/lib/query-keys";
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
  const edits = useGuideEdits();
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
          edits={edits}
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
  readonly submitted: {
    readonly text: string;
    readonly confirmed: boolean;
  } | null;
};

function guideVersion(
  data: EnvironmentConfigurationGuideGetResponseV11 | undefined,
): GuideVersion | null {
  if (data?.outcome === "ok") return data;
  if (data?.outcome === "unset") return { text: "", revision: data.revision };
  return null;
}

type GuideEdit = {
  // Only local edits and discards advance this. A read can replace the draft
  // to record a revision without changing which edit a write belongs to.
  readonly editNumber: number;
  readonly draft: GuideDraft | null;
  readonly issue: ConfigurationWriteIssue;
  readonly resetCount: number;
};

type ChangeEdit = (edit: GuideEdit) => GuideEdit;
type GuideEdits = {
  readonly get: (key: string) => GuideEdit;
  readonly update: (key: string, change: ChangeEdit) => void;
};

const emptyEdit: GuideEdit = {
  editNumber: 0,
  draft: null,
  issue: null,
  resetCount: 0,
};

function reconcileGuide(edit: GuideEdit, current: GuideVersion): GuideEdit {
  const { draft } = edit;
  if (draft === null || draft.submitted === null) return edit;
  const { text, confirmed } = draft.submitted;
  const matched = current.text === text;
  // A lost reply proves nothing by itself. Only the submitted text's own
  // revision can advance typing that happened during readback.
  if ((matched || confirmed) && draft.value === text)
    return { ...edit, draft: null };
  const base = matched ? current : draft.base;
  const conflict = !matched && current.revision !== draft.base.revision;
  return {
    ...edit,
    draft:
      draft.value === base.text
        ? null
        : { base, value: draft.value, submitted: null },
    issue: conflict ? { kind: "conflict", changedBy: null } : null,
  };
}

// An inventory poll can remove the editor or temporarily pick another computer.
// Keep each edit on the open page under its viewer/environment/host query hash.
function useGuideEdits(): GuideEdits {
  const [entries, setEntries] = useState<ReadonlyMap<string, GuideEdit>>(
    () => new Map(),
  );
  const cache = useQueryClient().getQueryCache();
  const update = useCallback((key: string, change: ChangeEdit) => {
    setEntries((previous) => {
      const original = previous.get(key) ?? emptyEdit;
      const next = change(original);
      return next === original ? previous : new Map(previous).set(key, next);
    });
  }, []);
  useEffect(
    () =>
      cache.subscribe((event) => {
        // An equal answer after a peer Reset is still a completed network read.
        if (
          event.type !== "updated" ||
          event.action.type !== "success" ||
          event.action.manual === true
        )
          return;
        const key = event.query.queryHash;
        const query =
          cache.get<EnvironmentConfigurationGuideGetResponseV11>(key);
        if (
          query === undefined ||
          !hostQueryKeys.matchesMethodOnAnyHost(
            query.queryKey,
            "environment.configuration.guide.get",
          )
        )
          return;
        const current = guideVersion(query.state.data);
        if (current !== null)
          update(key, (edit) => reconcileGuide(edit, current));
      }),
    [cache, update],
  );
  return { get: (key) => entries.get(key) ?? emptyEdit, update };
}

function GuideOnHost({
  target,
  needsHost,
  edits,
}: {
  readonly target: GuideTarget;
  readonly needsHost: ReactNode;
  readonly edits: GuideEdits;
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
  const key = query.entryHash;
  const edit = edits.get(key);
  const change = (update: ChangeEdit): void => edits.update(key, update);
  const changeIfCurrent = (update: ChangeEdit): void =>
    change((previous) =>
      previous.editNumber === edit.editNumber ? update(previous) : previous,
    );
  const setDraft = (draft: GuideDraft | null): void =>
    change((previous) => ({
      ...previous,
      editNumber: previous.editNumber + 1,
      draft,
      issue: null,
    }));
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
                setDraft({
                  base: current,
                  value: "",
                  submitted: null,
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
        entryHash={key}
        onDraft={setDraft}
        onIssue={(issue) =>
          changeIfCurrent((previous) => ({ ...previous, issue }))
        }
        onSubmitted={(text, confirmed) =>
          change((previous) => {
            if (
              previous.draft === null ||
              previous.draft.base !== edit.draft?.base
            )
              return previous;
            return {
              ...previous,
              draft: { ...previous.draft, submitted: { text, confirmed } },
            };
          })
        }
        onReset={() =>
          changeIfCurrent((previous) => ({
            ...emptyEdit,
            editNumber: previous.editNumber + 1,
            resetCount: previous.resetCount + 1,
          }))
        }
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
    draft.submitted === null &&
    draft.value !== draft.base.text
  );
}

function TeamGuideEditor(props: {
  readonly target: GuideTarget;
  readonly version: GuideVersion;
  readonly draft: GuideDraft | null;
  readonly showWinner: boolean;
  readonly onDraft: (draft: GuideDraft | null) => void;
  readonly entryHash: string;
  readonly onSubmitted: (text: string, confirmed: boolean) => void;
  readonly onReset: () => void;
  /** A save's or a reset's answer: a lost compare-and-set, or not saved. */
  readonly onIssue: (issue: ConfigurationWriteIssue) => void;
}): ReactNode {
  const { target, version, draft, showWinner } = props;
  const personal = useConfigurationIsPersonal();
  const teamName = useConfigurationName();
  const { set, reset } = useConfigurationGuideMutations(target, {
    entryHash: props.entryHash,
    onSubmitted: props.onSubmitted,
    onSaveAnswer: (result) =>
      props.onIssue(typedWriteIssue(result, "Couldn't save the guide.")),
    onReset: props.onReset,
  });
  const canReset = useHostSupportsMethod(
    target.client.getActiveHostId(),
    "environment.configuration.guide.reset",
  );
  const base = draft?.base ?? version;
  const value = showWinner ? version.text : (draft?.value ?? version.text);
  const busy = set.isPending || reset.isPending;
  const setValue = (text: string): void => {
    props.onDraft(
      text === base.text && draft?.submitted === null
        ? null
        : {
            base,
            value: text,
            submitted: draft?.submitted ?? null,
          },
    );
  };
  const [confirm, setConfirm] = useState(false);
  const showResetConfirmation = confirm && canReset;
  const save = (): void => {
    set.mutate({
      environmentId: target.environmentId,
      text: value,
      revision: base.revision,
    });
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
            onClick={() => props.onDraft(null)}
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

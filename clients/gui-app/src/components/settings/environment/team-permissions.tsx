import { X } from "lucide-react";
import type { PolicyPutAnswer } from "@traycer-clients/shared/environment/configuration-settings";
import { useSignInLifetime } from "@/hooks/auth/use-verified-session";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { environmentMutationKeys } from "@/lib/query-keys";
import { useConfigurationSaving } from "@/hooks/environment/team/use-configuration-saving";
import { useState, type ReactNode } from "react";
import { MarkdownEditPreview } from "@/components/markdown-edit-preview";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import {
  useConfigurationPolicyQuery,
  useConfigurationPolicyMutation,
} from "@/hooks/environment/team/use-policy-query";
import {
  useConfigurationSource,
  useCanEditConfiguration,
  useConfigurationIsPersonal,
} from "./configuration-source";
import {
  canChangeSentence,
  useConfigurationCanChangeNames,
} from "@/hooks/environment/team/can-change-names";
import { ConfigurationConflict } from "./configuration-conflict";
import { ConfigurationReadFailed } from "./team-read-failed";
import { useConfigurationName } from "./team-pick-label";

/** The selected environment's versioned approval policy. */
export function EnvironmentPolicy(): ReactNode {
  const query = useConfigurationPolicyQuery();
  const read = useBoundedRead(query);
  const source = useConfigurationSource();
  const viewer = useCloudChatViewerId();
  const lifetime = useSignInLifetime();
  return (
    <div className="flex flex-col gap-3">
      {read.pending ? <MutedAgentSpinner /> : null}
      {read.failed ? (
        <ConfigurationReadFailed page="permissions" onRetry={read.retry} />
      ) : null}
      {query.data === undefined ? null : (
        <TeamPolicyEditor
          key={JSON.stringify([
            source.kind === "pool" ? source.environmentId : null,
            viewer,
            lifetime,
          ])}
          body={query.data.body}
          refreshing={query.isFetching}
          revision={query.data.revision}
          readFailed={read.failed}
        />
      )}
    </div>
  );
}

interface Policy {
  readonly body: string;
  readonly revision: number | null;
}

interface PolicyEdit extends Policy {
  // A refusal advances the retry revision without replacing the editor or its selection.
  readonly editorRevision: number | null;
}

// A failed reread can leave the query behind even after another save starts.
function currentPolicy(read: Policy, saved: Policy | null): Policy {
  if (saved === null || saved.revision === null) return read;
  return read.revision !== null && read.revision >= saved.revision
    ? read
    : saved;
}

function PolicySaveError({
  result,
}: {
  readonly result: PolicyPutAnswer | undefined;
}): ReactNode {
  if (result?.outcome === "forbidden")
    return (
      <p role="status" className="text-ui-sm text-muted-foreground">
        You no longer have access to change this policy.
      </p>
    );
  if (result?.outcome === "refused" && result.reason !== "policy_stale")
    return (
      <p role="status" className="text-ui-sm text-muted-foreground">
        This policy could not be saved.
      </p>
    );
  return null;
}

function TeamPolicyEditor(
  props: Policy & {
    readonly refreshing: boolean;
    readonly readFailed: boolean;
  },
): ReactNode {
  const personal = useConfigurationIsPersonal();
  const teamName = useConfigurationName();
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const namesThatCanChange = useConfigurationCanChangeNames();
  const [edit, setEdit] = useState<PolicyEdit | null>(null);
  const [saved, setSaved] = useState<Policy | null>(null);
  const [confirm, setConfirm] = useState<{ revision: number | null } | null>(
    null,
  );
  const [conflict, setConflict] = useState(false);
  const { saving: locked, mutationKey } = useConfigurationSaving(
    environmentMutationKeys.configurationPolicyPut(),
    {
      environmentId: source.kind === "pool" ? source.environmentId : null,
      revision: props.revision,
      item: null,
    },
    props.refreshing,
  );
  const mutation = useConfigurationPolicyMutation(mutationKey);
  const saving = locked || mutation.isPending;
  const current = currentPolicy(props, saved);
  const { body, revision } = edit ?? current;
  const editorRevision = edit === null ? revision : edit.editorRevision;
  const save = (text: string, base: number | null): void => {
    if (source.kind !== "pool" || !canEdit) return;
    mutation.mutate(
      {
        environmentId: source.environmentId,
        body: text,
        policyVersion: base?.toString() ?? null,
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "saved") {
            setSaved({ body: text, revision: result.policyRevision });
            setEdit(null);
            setConflict(false);
            setConfirm(null);
          } else if (
            result.outcome === "refused" &&
            result.reason === "policy_stale"
          ) {
            setConfirm(null);
            setConflict(true);
            // A third member can save before our reread. Only a refusal
            // naming that revision lets the next Save replace it.
            if (result.conflictRevision !== null && edit !== null) {
              setEdit({ ...edit, revision: result.conflictRevision });
            }
          }
        },
      },
    );
  };
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-ui-sm font-medium">Approval policy</h2>
      {conflict ? (
        <div className="flex items-center gap-2">
          <ConfigurationConflict changedBy={null} />
          {edit !== null ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={saving || props.refreshing || props.readFailed}
              onClick={() => {
                setEdit(null);
                setConflict(false);
              }}
            >
              Use their version
            </Button>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Dismiss conflict"
            onClick={() => setConflict(false)}
          >
            <X />
          </Button>
        </div>
      ) : null}
      {/* CodeMirror delays outside changes while typing. Replace the document
          immediately when a different revision becomes the basis for edits. */}
      <MarkdownEditPreview
        key={editorRevision}
        value={body}
        onChange={(text) =>
          setEdit(
            text === current.body
              ? null
              : { body: text, revision, editorRevision },
          )
        }
        language="markdown"
        readOnly={!canEdit || saving}
        placeholder={undefined}
        ariaLabel="Approval policy"
        testId="team-approval-policy"
        showPreview={canEdit}
      />
      {canEdit ? (
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={() => setConfirm({ revision })}
          >
            Reset to default
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={body === current.body || saving}
            onClick={() => save(body, revision)}
          >
            Save{saving ? <MutedAgentSpinner /> : null}
          </Button>
        </div>
      ) : (
        <p className="text-ui-xs text-muted-foreground">
          {canChangeSentence(namesThatCanChange, "this")}
        </p>
      )}
      <PolicySaveError result={mutation.data} />
      <ConfirmDestructiveDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title="Reset the approval policy?"
        description={
          personal
            ? "This removes your custom rules and goes back to the default approval policy on every computer and sandbox running Personal."
            : `This removes ${teamName}'s custom rules and goes back to the default approval policy for every member's agents.`
        }
        cascadeSummary={null}
        actionLabel="Reset to default"
        isPending={saving}
        blockedReason={null}
        onConfirm={() => {
          if (confirm) save("", confirm.revision);
        }}
      />
    </section>
  );
}

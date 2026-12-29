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
  const [conflict, setConflict] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {conflict ? <ConfigurationConflict changedBy={null} /> : null}
      {read.pending ? <MutedAgentSpinner /> : null}
      {read.failed ? (
        <ConfigurationReadFailed page="permissions" onRetry={read.retry} />
      ) : null}
      {query.data === undefined ? null : (
        <TeamPolicyEditor
          key={query.data.revision}
          body={query.data.body}
          refreshing={query.isFetching}
          revision={query.data.revision}
          onConflict={() => setConflict(true)}
        />
      )}
    </div>
  );
}

function TeamPolicyEditor(props: {
  readonly body: string;
  readonly refreshing: boolean;
  readonly revision: number | null;
  readonly onConflict: () => void;
}): ReactNode {
  const personal = useConfigurationIsPersonal();
  const teamName = useConfigurationName();
  const source = useConfigurationSource();
  const canEdit = useCanEditConfiguration();
  const namesThatCanChange = useConfigurationCanChangeNames();
  const { saving, mutationKey } = useConfigurationSaving(
    environmentMutationKeys.configurationPolicyPut(),
    {
      environmentId: source.kind === "pool" ? source.environmentId : null,
      revision: props.revision,
      item: null,
    },
    props.refreshing,
  );
  const mutation = useConfigurationPolicyMutation(mutationKey);
  const [body, setBody] = useState(props.body);
  const [confirm, setConfirm] = useState(false);
  const save = (text: string): void => {
    if (source.kind !== "pool") return;
    mutation.mutate(
      {
        environmentId: source.environmentId,
        body: text,
        policyVersion: props.revision?.toString() ?? null,
      },
      {
        onSuccess: (result) => {
          if (result.outcome === "saved") setConfirm(false);
          else if (
            result.outcome === "refused" &&
            result.reason === "policy_stale"
          )
            props.onConflict();
        },
      },
    );
  };
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-ui-sm font-medium">Approval policy</h2>
      <MarkdownEditPreview
        value={body}
        onChange={setBody}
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
            onClick={() => setConfirm(true)}
          >
            Reset to default
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={body === props.body || saving}
            onClick={() => save(body)}
          >
            Save{saving ? <MutedAgentSpinner /> : null}
          </Button>
        </div>
      ) : (
        <p className="text-ui-xs text-muted-foreground">
          {canChangeSentence(namesThatCanChange, "this")}
        </p>
      )}
      {mutation.data?.outcome === "forbidden" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          You no longer have access to change this policy.
        </p>
      ) : null}
      {mutation.data?.outcome === "refused" &&
      mutation.data.reason !== "policy_stale" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          This policy could not be saved.
        </p>
      ) : null}
      <ConfirmDestructiveDialog
        open={confirm}
        onOpenChange={setConfirm}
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
        onConfirm={() => save("")}
      />
    </section>
  );
}

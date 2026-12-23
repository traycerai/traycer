import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import {
  editSandboxSetupScript,
  SandboxSetupAccountError,
  type SandboxSetupTarget,
} from "./sandbox-setup-account";
import { SandboxSetupError } from "./sandbox-setup-cards";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

interface EditScriptProps {
  readonly target: SandboxSetupTarget;
  readonly versionId: string;
  readonly turnOnCount: number;
  readonly script: string;
  readonly onClose: () => void;
}

export function SandboxSetupScriptEditor(props: EditScriptProps) {
  const version = useSandboxSetupVersion(
    props.target.environmentId,
    props.versionId,
  );
  const readVersion = version.data?.version;
  const content =
    readVersion !== undefined && "content" in readVersion
      ? readVersion.content
      : undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Script</DialogTitle>
        </DialogHeader>
        {version.isPending ? <SandboxSetupWorking /> : null}
        {version.isError || (!version.isPending && content === undefined) ? (
          <SandboxSetupError operation="load" />
        ) : null}
        {content !== undefined ? (
          <ScriptForm {...props} needsSecrets={content.needsSecrets} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ScriptForm(
  props: EditScriptProps & { readonly needsSecrets: boolean },
) {
  const { target, versionId, turnOnCount, needsSecrets, onClose } = props;
  const [editedScript, setEditedScript] = useState<string | null>(null);
  const script = editedScript ?? props.script;
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, target.environmentId),
    });
  const edit = usePressCapturedMutation(
    () => {
      if (auth === null) throw new Error("Could not save setup.");
      return auth.environmentCloud();
    },
    {
      mutationKey: sandboxSetupQueryKeys.action(target.environmentId, "edit"),
      mutationFn: (script: string, cloud) =>
        editSandboxSetupScript(cloud, {
          ...target,
          turnOnCount,
          baseVersionId: versionId,
          script,
          needsSecrets,
        }),
      onSuccess: refresh,
      onError: (error) => {
        if (isStaleEdit(error)) return refresh();
        return undefined;
      },
    },
  );
  const stale = isStaleEdit(edit.error);
  return (
    <>
      {stale ? <SandboxSetupVersionBadge pill="changed" /> : null}
      <Textarea
        aria-label="Script"
        font="mono"
        size="code"
        rows={7}
        value={script}
        onChange={(event) => setEditedScript(event.currentTarget.value)}
      />
      {edit.isError ? <SandboxSetupError operation="save" /> : null}
      <DialogFooter>
        <Button
          type="button"
          disabled={edit.isPending || stale || script === props.script}
          aria-busy={edit.isPending}
          onClick={() => edit.mutate(script, { onSuccess: onClose })}
        >
          Save
          {edit.isPending ? <SandboxSetupWorking /> : null}
        </Button>
      </DialogFooter>
    </>
  );
}

function isStaleEdit(error: unknown): boolean {
  return (
    error instanceof SandboxSetupAccountError &&
    error.code === "setup_out_of_date"
  );
}

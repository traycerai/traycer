import type { ReactNode } from "react";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import { requestSandboxPage } from "@/stores/sandboxes/sandbox-page-request-store";

export function StagedStopFailure(props: {
  readonly stage: StagedSandbox;
  readonly onRetry: () => void;
}): ReactNode {
  const { stage } = props;
  const sandboxId = stage.createdSandboxId ?? "";
  const operation = useSandboxOperation(sandboxId);
  return (
    <SandboxOperationFailure
      sandboxId={sandboxId}
      name={stage.target.name}
      configuration={stage.target.configuration}
      operation={
        operation?.kind === "failed" && operation.verb === "stop"
          ? operation
          : null
      }
      busy={operation?.kind === "pending"}
      onDetails={() => requestSandboxPage(sandboxId, null)}
      onRetry={props.onRetry}
    />
  );
}

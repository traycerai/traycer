import { useSandboxSnapshot } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxActionCheck } from "@/hooks/sandboxes/use-sandbox-action-check";
import { SandboxOutcomeLine } from "@/components/hosts/sandbox-operation-outcome";
import type { ReactNode } from "react";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { SandboxOperationFailure } from "@/components/hosts/sandbox-operation-failure";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";

export function StagedStopFailure(props: {
  readonly children: ReactNode;
  readonly stage: StagedSandbox;
  readonly onRetry: () => void;
}): ReactNode {
  const { stage } = props;
  const sandboxId = stage.createdSandboxId ?? "";
  const list = useSandboxSnapshot();
  const row = list.data?.sandboxes.find(
    (candidate) => candidate.id === sandboxId,
  );
  const operation = useSandboxOperation(row ?? sandboxId);
  const checkAgain = useSandboxActionCheck(sandboxId, "stop", props.onRetry);
  if (operation?.kind === "evidence" && operation.verb === "stop") {
    return (
      <>
        {props.children}
        <SandboxOutcomeLine
          sandboxId={sandboxId}
          name={stage.target.name}
          outcome={operation}
          onCheck={() => void checkAgain()}
          onRetry={props.onRetry}
        />
      </>
    );
  }
  return (
    <>
      {props.children}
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
        onRetry={props.onRetry}
      />
    </>
  );
}

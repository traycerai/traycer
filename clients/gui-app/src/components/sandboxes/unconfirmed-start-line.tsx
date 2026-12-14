import type { ReactNode } from "react";
import type { SandboxOperationEvidence } from "@traycer/protocol/host/sandbox-control";
import {
  CANNOT_CONFIRM_YET,
  sandboxOperationMessage,
} from "@/lib/sandboxes/sandbox-strings";

export function UnconfirmedStartLine(props: {
  readonly name: string;
  readonly evidence: SandboxOperationEvidence | undefined;
}): ReactNode {
  return (
    <>
      <strong>{CANNOT_CONFIRM_YET}</strong>
      {props.evidence ? (
        <>
          {" "}
          <span>{sandboxOperationMessage(props.name, props.evidence)}</span>
        </>
      ) : null}
    </>
  );
}

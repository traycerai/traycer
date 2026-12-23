import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import {
  RequestCommand,
  RequestShell,
  RequestWhy,
} from "@/components/chat/segments/request-shell";

/**
 * The host's warning that a command ran without being checked first, drawn in
 * the bubble every settled request is: the warning icon, "Ran unchecked" and
 * the command, opening to the whole command. The notice's message names the
 * command after its first colon.
 */
export function UncheckedCommandLine(props: {
  readonly message: string | null;
}): ReactNode {
  const command = uncheckedCommandOf(props.message);
  return (
    <RequestShell
      find={null}
      label="Command that ran unchecked"
      kind="Permission"
      askedAt={null}
      aside={null}
      footer={null}
      settled={{
        icon: TriangleAlert,
        tone: "warning",
        verdict: "Ran unchecked",
        subject: command,
        mono: true,
        at: null,
        answerLink: null,
        notice: null,
        facts: null,
      }}
    >
      {command.length === 0 ? null : <RequestCommand command={command} />}
      <RequestWhy>This command ran without being checked first.</RequestWhy>
    </RequestShell>
  );
}

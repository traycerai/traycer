import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { uncheckedCommandOf } from "@traycer/protocol/host/agent/gui/unchecked-command";
import { useCardFind } from "@/stores/chats/chat-find-force-store-context";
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
  readonly findUnitId: string;
}): ReactNode {
  const command = uncheckedCommandOf(props.message);
  const find = useCardFind(props.findUnitId);
  return (
    <RequestShell
      find={find}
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
      {command.length === 0 ? null : (
        <div data-chat-find-unit={props.findUnitId}>
          <RequestCommand command={command} />
        </div>
      )}
      <RequestWhy>This command ran without being checked first.</RequestWhy>
    </RequestShell>
  );
}

import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import {
  OutcomeLine,
  RequestCommand,
  RequestWhy,
} from "@/components/chat/segments/request-shell";

/**
 * The host's warning that a command ran without being checked first, drawn as
 * the line every settled request is: the warning icon, "Ran unchecked" and
 * the command, opening downward to the whole command. The notice's message
 * names the command after its first colon.
 */
export function UncheckedCommandLine(props: {
  readonly message: string | null;
}): ReactNode {
  const message = props.message ?? "";
  const colon = message.indexOf(": ");
  const command = colon === -1 ? message : message.slice(colon + 2);
  return (
    <OutcomeLine
      initiallyOpen={false}
      findUnitId={null}
      icon={TriangleAlert}
      tone="warning"
      verdict="Ran unchecked"
      subject={command}
      mono
      at={null}
      details={
        command.length === 0 ? null : (
          <>
            <RequestCommand command={command} faded={false} />
            <RequestWhy>
              This command ran without being checked first.
            </RequestWhy>
          </>
        )
      }
      notice={null}
    />
  );
}

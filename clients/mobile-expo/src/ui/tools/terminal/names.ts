import { terminalSessionLabel } from "@/lib/terminals/terminal-title";
import type { TerminalRow } from "./authority";

/** What a terminal is called, as every surface of the reference app names it. */
export function terminalName(
  row: TerminalRow,
  taskId: string | null,
  hostName: string,
) {
  return terminalSessionLabel(
    row.session,
    taskId === null ? null : { epicId: taskId, hostName },
  );
}

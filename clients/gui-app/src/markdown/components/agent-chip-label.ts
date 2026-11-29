const UNTITLED_AGENT_LABEL = "Untitled agent";

/** The label an agent chip draws for a known agent: its title, or "Untitled agent". */
export function titleOrUntitled(title: string | null): string {
  return title === null || title.trim().length === 0
    ? UNTITLED_AGENT_LABEL
    : title;
}

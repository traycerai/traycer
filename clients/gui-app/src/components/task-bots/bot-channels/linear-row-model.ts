import type { Row } from "@traycer/protocol/environment/connector-linear-app";
import { CONNECTOR_LIST_COPY as COPY } from "@traycer/protocol/environment/connector-list";
import type { ServiceRowStatus } from "./service-row";

function everyComment(teams: readonly string[]): string {
  if (teams.length === 0) return "";
  const [name] = teams;
  const where =
    teams.length > 1
      ? `${teams.length.toLocaleString()} teams`
      : name || "a team";
  return ` · all comments in ${where}`;
}

/** Only the title read back from Linear can be used as a mention. */
export function linearHandle({ state, name }: Row): string | null {
  return name === null || state === "reinstall" || state === "service"
    ? null
    : `@${name}`;
}

export function linearStatus(
  row: Row,
  teams: readonly string[],
): ServiceRowStatus {
  const { state, name, workspaceName } = row;
  const handle = name === null ? "" : `@${name}`;
  const live = { text: handle + everyComment(teams), tone: "plain" } as const;
  switch (state) {
    case "connected":
      return live;
    case "no_teams":
      return {
        text: `${handle} · No Linear team`,
        tone: "notice",
      };
    case "full":
      return {
        text: "Traycer can’t add another bot here yet. Try again later.",
        tone: "notice",
      };
    case "needs_admin":
      return { text: COPY.needsLinearAdmin(workspaceName), tone: "notice" };
    case "waiting_admin":
      return {
        text: COPY.waitingForLinearAdmin(workspaceName),
        tone: "notice",
      };
    case "name_refused":
      return {
        text: handle
          ? `${handle} · new name not accepted`
          : "Linear didn’t accept this name",
        tone: "notice",
      };
    case "needs_approval":
      if (handle)
        return { text: `${handle} · new name needs approval`, tone: "notice" };
      return { text: "Needs approval again", tone: "notice" };
    case "service":
    case "reinstall":
      return { text: "Needs approval again", tone: "notice" };
    case "naming":
    case "waiting":
      return waiting(row, live);
    default:
      return { text: "", tone: "plain" };
  }
}

function waiting(
  { state, name, number }: Row,
  live: ServiceRowStatus,
): ServiceRowStatus {
  if (state === "naming" && name) return live;
  return {
    text:
      number === null
        ? "Waiting for Linear"
        : `Waiting for Linear · Traycer bot ${number}`,
    tone: "notice",
  };
}

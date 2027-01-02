import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import { buildShortHostIds } from "@/components/settings/environments/environments-page-model";

/** A session a computer or a sandbox holds, which sets nothing else up. */
export function isComputerSession(session: UserSessionListItem): boolean {
  return session.clientKind === "host" || session.clientKind === "sandbox";
}

export function presentText(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * What to call each listed session, by `familyId`: its own label, and for
 * computers that share a name also the short ID that Hosts tells them apart by.
 * A session with no name has no entry.
 */
export function sessionNames(
  sessions: readonly UserSessionListItem[],
): ReadonlyMap<string, string> {
  const shortIds = buildShortHostIds(
    sessions.filter(isComputerSession).flatMap((session) => {
      const name = presentText(session.displayLabel);
      return name === null || typeof session.hostId !== "string"
        ? []
        : [{ hostId: session.hostId, name }];
    }),
  );
  return new Map(
    sessions.flatMap((session) => {
      const name = presentText(session.displayLabel);
      if (name === null) return [];
      const id =
        isComputerSession(session) && typeof session.hostId === "string"
          ? shortIds.get(session.hostId)
          : undefined;
      return [
        [
          session.familyId,
          id?.isDuplicateName === true ? `${name} (${id.shortId})` : name,
        ],
      ];
    }),
  );
}

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * The computers that sign out with this session because it set them up, in
 * words; `null` with none.
 */
export function alsoSignsOut(
  session: UserSessionListItem,
  sessions: readonly UserSessionListItem[],
  names: ReadonlyMap<string, string>,
): string | null {
  if (isComputerSession(session)) return null;
  if (session.setUpBy === undefined) {
    // This server doesn't say which.
    return "This also signs out any computer this session set up. You may need to sign in there again.";
  }
  const computers = sessions.filter(
    ({ setUpBy, revoked }) => setUpBy === session.familyId && !revoked,
  );
  if (computers.length === 0) return null;
  const named = computers.flatMap(({ familyId }) => names.get(familyId) ?? []);
  const unnamed = computers.length - named.length;
  const count = `${unnamed} ${named.length === 0 ? "" : "other "}${unnamed === 1 ? "computer" : "computers"}`;
  const all = LIST.format(unnamed === 0 ? named : [...named, count]);
  return `This also signs out ${all}, because this session set ${computers.length === 1 ? "it" : "them"} up. You may need to sign in there again.`;
}

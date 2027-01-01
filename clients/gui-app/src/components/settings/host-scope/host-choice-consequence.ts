import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import {
  awakeHourlyRate,
  formatSandboxCost,
  shortAwakePriceLabel,
  TEAM_ACCOUNT_UNAVAILABLE,
  UNPRICED_AWAKE_RATE,
  usesCreditsClause,
} from "@/lib/sandboxes/sandbox-strings";

export type HostChoiceMode = "view" | "stage" | "wake" | "sweep" | "transfer";

interface HostChoiceOwner {
  readonly kind: HostScopeSandbox["ownerKind"];
  readonly id: string | null;
  readonly name: string | null;
}

/** A missing team display name must never expose its account ID. */
function teamOwner(id: string | null, name: string | null): HostChoiceOwner {
  const label = name?.trim();
  return { kind: "team", id, name: label && label !== id ? label : null };
}

function ownerFromPrincipal(host: HostScopeOption): HostChoiceOwner | null {
  const owner = host.item?.owner ?? host.entry?.owner;
  if (owner?.kind === "team") return teamOwner(owner.id, owner.name);
  if (owner?.kind === "user") return { kind: "user", id: owner.id, name: null };
  return null;
}

function ownerFromDirectoryTeam(host: HostScopeOption): HostChoiceOwner | null {
  const entry = host.entry;
  if (entry === null || !isRemoteHostDirectoryEntry(entry)) return null;
  const directorySandbox = entry.sandbox;
  const teamId = directorySandbox?.ownerTeamId ?? null;
  const teamName = directorySandbox?.ownerTeamName ?? null;
  if (teamId === null && teamName === null && !host.sandbox?.teamOwned) {
    return null;
  }
  return teamOwner(teamId, teamName);
}

function ownerWhenUnlabeled(host: HostScopeOption): HostChoiceOwner {
  const kind = host.sandbox?.ownerKind;
  if (kind !== undefined) return { kind, id: null, name: null };
  if (host.kind === "machine") return teamOwner(null, null);
  return {
    kind: host.kind === "personal" ? "user" : "unknown",
    id: null,
    name: null,
  };
}

/**
 * Whose sandbox it is. The owning configuration also pays for it, whoever woke
 * it last, unless its row names a team that does (`hostChoicePayer`).
 */
export function hostChoiceOwner(host: HostScopeOption): HostChoiceOwner {
  return (
    ownerFromPrincipal(host) ??
    ownerFromDirectoryTeam(host) ??
    ownerWhenUnlabeled(host)
  );
}

/** Who pays for a sandbox; `unavailable` is a team the app cannot name. */
type HostChoicePayer = HostChoiceOwner | { readonly kind: "unavailable" };

/** A person's own sandbox that a team pays for: its row says so, not its owner. */
export function hostChoiceSponsored(sandbox: HostScopeSandbox): boolean {
  return Boolean(sandbox.summary?.payerTeamId);
}

/**
 * Null means a personal Automations host the server leaves unpriced, which it
 * does only for a pod it does not meter. A priced one has the person as payer.
 * Unknown billing still has a payer record. Only its row says who pays for a
 * person's own sandbox, so one with no row yet has an unknown payer.
 */
export function hostChoicePayer(
  host: HostScopeOption,
  sandbox: HostScopeSandbox,
): HostChoicePayer | null {
  if (hostChoiceSponsored(sandbox)) {
    return sandbox.payerTeamName === undefined
      ? { kind: "unavailable" }
      : teamOwner(null, sandbox.payerTeamName);
  }
  const payer = hostChoiceOwner(host);
  if (payer.kind !== "user") return payer;
  if (sandbox.summary === null)
    return { kind: "unknown", id: null, name: null };
  return sandbox.summary.kind === "automation" &&
    sandbox.summary.priceMcPerHour === null
    ? null
    : payer;
}

function compactPayer(payer: HostChoicePayer): string {
  switch (payer.kind) {
    case "user":
      return "Your credits";
    case "team":
      return payer.name ?? "Your team";
    case "unknown":
      return "Payer unknown";
    case "unavailable":
      return TEAM_ACCOUNT_UNAVAILABLE;
  }
}

function compactRate(sandbox: HostScopeSandbox): string {
  const price = sandbox.summary?.priceMcPerHour;
  if (!price) return "Billed hourly";
  if (!price.offer && price.awakeMc > 0)
    return `${formatSandboxCost(price.awakeMc)}/h`;
  return shortAwakePriceLabel(price.awakeMc, price.offer ?? null);
}

export function hostChoiceWakeLabel(host: HostScopeOption): string | null {
  const sandbox = host.sandbox;
  if (sandbox === null || !isSleepingSandboxPick(host)) return null;
  const payer = hostChoicePayer(host, sandbox);
  return payer === null
    ? "Wake · No charge"
    : `Wake · ${compactRate(sandbox)} · ${compactPayer(payer)}`;
}

export function hostChoiceWakeCost(
  host: HostScopeOption,
  sandbox: HostScopeSandbox,
): string {
  const payer = hostChoicePayer(host, sandbox);
  if (payer === null) return "No charge";
  const price = sandbox.summary?.priceMcPerHour ?? null;
  const rate =
    price === null
      ? UNPRICED_AWAKE_RATE
      : `${awakeHourlyRate(price.awakeMc, price.offer ?? null)} while awake`;
  if (payer.kind === "unknown" || payer.kind === "unavailable")
    return `${rate} · ${compactPayer(payer)}`;
  const credits = usesCreditsClause(
    payer.kind === "team"
      ? { kind: "team", teamName: payer.name ?? "your team" }
      : { kind: "personal" },
  );
  return `${rate} · ${credits}`;
}

export function hostChoiceConsequence(
  host: HostScopeOption,
  mode: HostChoiceMode,
): string | null {
  const sandbox = host.sandbox;
  if (sandbox === null || !isSleepingSandboxPick(host)) return null;
  switch (mode) {
    case "view":
      return "View without waking";
    case "stage":
      // Staging needs the sandbox ID from the summary. Released pods have no stage.
      return sandbox.summary === null || sandbox.state === "released"
        ? null
        : "Selecting won’t wake it";
    case "sweep":
      return `Wakes on switch · ${hostChoiceWakeCost(host, sandbox)}`;
    case "wake":
    case "transfer":
      return `Wakes on selection · ${hostChoiceWakeCost(host, sandbox)}`;
  }
}

/** Compare the terms offered at the gesture to the live row. Displayed prices are rounded. */
export function hostChoiceWakeTermsKey(host: HostScopeOption): string | null {
  const sandbox = host.sandbox;
  if (sandbox === null || !isSleepingSandboxPick(host)) return null;
  const payer = hostChoiceOwner(host);
  const summary = sandbox.summary;
  const price = summary?.priceMcPerHour;
  return JSON.stringify([
    host.hostId,
    sandbox.state,
    summary?.id,
    summary?.kind,
    summary?.environmentId,
    summary?.payerTeamId ?? null,
    payer.kind,
    payer.id,
    payer.name,
    price?.awakeMc,
    price?.suspendedMc,
    price?.stoppedMc,
    price?.offer?.startAwakeMc,
    price?.offer?.ceilingAwakeMc,
  ]);
}

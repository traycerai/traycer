import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type {
  HostScopeOption,
  HostScopeSandbox,
} from "@/components/settings/host-scope/host-scope-model";
import { answeredDestroyState } from "@/hooks/sandboxes/record-answered-destroy-state";
import {
  awakeHourlyRate,
  formatSandboxCost,
  shortAwakePriceLabel,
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

/** The owning configuration also pays for a sandbox, whoever woke it last. */
export function hostChoiceOwner(host: HostScopeOption): HostChoiceOwner {
  return (
    ownerFromPrincipal(host) ??
    ownerFromDirectoryTeam(host) ??
    ownerWhenUnlabeled(host)
  );
}

/**
 * Null means a personal Automations host the server leaves unpriced, which it
 * does only for a pod it does not meter. A priced one has the person as payer.
 * Unknown billing still has a payer record.
 */
export function hostChoicePayer(
  host: HostScopeOption,
  sandbox: HostScopeSandbox,
): HostChoiceOwner | null {
  const payer = hostChoiceOwner(host);
  return sandbox.summary?.kind === "automation" &&
    sandbox.summary.priceMcPerHour === null &&
    payer.kind === "user"
    ? null
    : payer;
}

function compactPayer(payer: HostChoiceOwner): string {
  switch (payer.kind) {
    case "user":
      return "Your credits";
    case "team":
      return payer.name ?? "Your team";
    case "unknown":
      return "Payer unknown";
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
  if (payer.kind === "unknown") return `${rate} · Payer unknown`;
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

function matchesPersonalAgentSandboxSummary(
  summary: HostScopeSandbox["summary"],
  hostId: string,
): boolean {
  if (summary === null) return true;
  return (
    summary.hostId === hostId &&
    summary.kind === "agent" &&
    !summary.burst &&
    summary.setupBuild !== true &&
    summary.createdBy === null &&
    summary.wakePayer === null
  );
}

function isActiveSandboxRecord(
  host: HostScopeOption,
  sandbox: HostScopeSandbox,
): boolean {
  if (
    host.health.state === "removed" ||
    sandbox.state === "destroyed" ||
    sandbox.state === "destroying" ||
    sandbox.cachedListOnly === true ||
    host.item?.profile === "automation"
  )
    return false;
  const answered = answeredDestroyState(host.hostId);
  return (
    answered === null ||
    (sandbox.summary !== null && sandbox.summary.state !== answered)
  );
}

/**
 * Whether `host` is the signed-in person's own non-destroyed personal agent
 * sandbox, including while `Stop` has set `hosts.environment_id` to `null`.
 */
export function isOwnerPersonalSandbox(
  host: HostScopeOption,
  viewerId: string | null,
): boolean {
  const { sandbox } = host;
  if (
    viewerId === null ||
    sandbox === null ||
    sandbox.ownerKind !== "user" ||
    sandbox.teamOwned ||
    !isActiveSandboxRecord(host, sandbox)
  )
    return false;
  const owner = hostChoiceOwner(host);
  return (
    owner.kind === "user" &&
    owner.id === viewerId &&
    matchesPersonalAgentSandboxSummary(sandbox.summary, host.hostId)
  );
}

interface PersonalSandboxFactSourceReadiness {
  readonly hasData: boolean;
  readonly isError: boolean;
  readonly fetching: boolean;
}

interface OwnerPersonalSandboxFactReadiness {
  readonly registry: PersonalSandboxFactSourceReadiness;
  readonly sandboxList: PersonalSandboxFactSourceReadiness;
}

function eligiblePersonalSandbox(
  host: HostScopeOption | undefined,
  viewerId: string | null,
): HostScopeSandbox | null {
  const sandbox = host?.sandbox ?? null;
  if (
    host === undefined ||
    viewerId === null ||
    sandbox === null ||
    sandbox.teamOwned ||
    !isActiveSandboxRecord(host, sandbox) ||
    !matchesPersonalAgentSandboxSummary(sandbox.summary, host.hostId)
  )
    return null;
  return sandbox;
}

function personalSandboxOwnerStatus(
  host: HostScopeOption,
  viewerId: string,
): "owner" | "missing" | "foreign" {
  const owner = host.item?.owner ?? host.entry?.owner;
  if (owner === undefined || owner === null) {
    return host.item === null ? "missing" : "foreign";
  }
  return owner.kind === "user" && owner.id === viewerId ? "owner" : "foreign";
}

function factStillPending(
  missing: boolean,
  source: PersonalSandboxFactSourceReadiness,
): boolean {
  return missing && (!source.hasData || source.isError || source.fetching);
}

/**
 * Whether `host` still awaits an unread, failed, or in-flight host-registry
 * owner or sandbox-list summary that could settle it as the signed-in person's
 * own personal agent sandbox.
 */
export function awaitsOwnerPersonalSandboxFacts(
  host: HostScopeOption | undefined,
  viewerId: string | null,
  readiness: OwnerPersonalSandboxFactReadiness,
): boolean {
  const sandbox = eligiblePersonalSandbox(host, viewerId);
  if (host === undefined || viewerId === null || sandbox === null) return false;
  const ownerStatus = personalSandboxOwnerStatus(host, viewerId);
  if (ownerStatus === "foreign") return false;
  return (
    factStillPending(ownerStatus === "missing", readiness.registry) ||
    factStillPending(sandbox.summary === null, readiness.sandboxList)
  );
}

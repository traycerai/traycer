import { Fragment, type ReactNode } from "react";
import { Box, Laptop, Monitor, Moon } from "lucide-react";
import { HOST_SANDBOX_UPDATING_WORD } from "@traycer/protocol/host/host-status";
import type { SandboxHourlyPrice } from "@traycer/protocol/host/sandbox-control";
import { hostNameFromLabel } from "@/lib/host/host-name";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import {
  awakePriceDollars,
  formatSandboxCost,
  formatSandboxDollars,
  sandboxSizeLabel,
  teamPaysValue,
  teamPossessive,
} from "@/lib/sandboxes/sandbox-strings";
import {
  hostChoiceOwner,
  hostChoicePayer,
  hostChoiceSponsored,
  hostChoiceWakeCost,
} from "./host-choice-consequence";
import type { HostChoice } from "./host-choice-model";
import {
  sandboxStateWord,
  hostFrozenWord,
  sandboxWordYieldsToHealth,
} from "./host-option-model";
import {
  formatArchitecture,
  formatHostVersion,
  formatPlatform,
  type HostScopeOption,
  type HostScopeSandbox,
} from "./host-scope-model";

type Fact = readonly [label: string, value: string | null];

/** The label and value grid of a details card; a fact without a value is left out. */
export function HostInfoFacts(props: {
  readonly facts: readonly Fact[];
}): ReactNode {
  return (
    <dl className="grid grid-cols-[fit-content(52%)_minmax(0,1fr)] gap-x-2.5 gap-y-2 border-t pt-2 text-ui-xs">
      {props.facts.map(([label, value]) =>
        value ? (
          <Fragment key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-end font-medium wrap-anywhere tabular-nums">
              {value}
            </dd>
          </Fragment>
        ) : null,
      )}
    </dl>
  );
}

function platformLabel(platform: string | null): string | null {
  const os = formatPlatform(platform);
  const arch = formatArchitecture(platform);
  if (!os || !arch || os === platform) return os;
  if (platform === "darwin-arm64") return `${os} · Apple silicon`;
  if (platform === "darwin-x64") return `${os} · Intel`;
  return `${os} · ${arch}`;
}

function lastSeen(choice: HostChoice): string | null {
  const stamp = choice.qualifiers?.lastSeenAt;
  if (!stamp) return null;
  const time = Date.parse(stamp);
  return Number.isFinite(time) ? formatSettingsDate(time, true) : null;
}

function computerFacts(choice: HostChoice, host: HostScopeOption): Fact[] {
  const online = host.health.state === "online" && !host.settingUp;
  let connection = host.health.label;
  if (host.settingUp) connection = "Setting up";
  else if (online)
    connection = choice.local ? "This computer" : "Remote · Online";
  else if (choice.local) connection = `This computer · ${connection}`;
  const owner = hostChoiceOwner(host);
  return [
    ["Connection", connection],
    ["Platform", platformLabel(host.platform)],
    [
      online ? "Host version" : "Last reported version",
      formatHostVersion(host.version),
    ],
    ["Last seen", online ? null : lastSeen(choice)],
    ["Owner", choice.ownerKey === "unknown" ? owner.name : choice.ownerLabel],
  ];
}

function rate(mc: number): string {
  return `${mc > 0 ? formatSandboxCost(mc) : formatSandboxDollars(mc)} / hour`;
}

function awakeRate(price: SandboxHourlyPrice | null): string {
  if (!price) return "Rate unknown";
  if (!price.offer) return rate(price.awakeMc);
  return `${awakePriceDollars(price.awakeMc, price.offer)} / hour`;
}

function storageRate(
  sandbox: HostScopeSandbox,
  price: SandboxHourlyPrice | null,
): Fact[] {
  if (!price) return [];
  switch (sandbox.state) {
    case "suspended":
    case "suspending":
      return [["While suspended", rate(price.suspendedMc)]];
    case "stopped":
    case "stopping":
      return [["While stopped", rate(price.stoppedMc)]];
    default:
      return [];
  }
}

function sandboxFacts(
  host: HostScopeOption,
  sandbox: HostScopeSandbox,
): Fact[] {
  const { summary } = sandbox;
  const status = summary?.updating
    ? HOST_SANDBOX_UPDATING_WORD
    : sandboxStateWord(sandbox);
  const frozenWord = hostFrozenWord(host);
  const facts: Fact[] = [
    ["Status", frozenWord === null ? status : `${status} · ${frozenWord}`],
    ["Connection", sandboxWordYieldsToHealth(host) ? host.health.label : null],
  ];
  const payer = hostChoicePayer(host, sandbox);
  if (payer === null) {
    facts.push(["Cost", "No charge"]);
  } else {
    const price = summary?.priceMcPerHour ?? null;
    let credits = "Payer unknown";
    if (payer.kind === "user") credits = "Your credits";
    if (payer.kind === "team")
      credits = `${teamPossessive(payer.name ?? "Your team")} credits`;
    facts.push(
      ["While awake", awakeRate(price)],
      ...storageRate(sandbox, price),
      hostChoiceSponsored(sandbox)
        ? ["Paid by", teamPaysValue(sandbox.payerTeamName ?? null)]
        : ["Paid from", credits],
    );
  }
  if (summary) {
    facts.push([
      "Size",
      `${sandboxSizeLabel(summary.cpus, summary.memoryMb, summary.grows ?? null)} RAM`,
    ]);
  }
  return facts;
}

/** A team inventory reports reachability, but no version, lifecycle or billing source. */
function inventoryFacts(choice: HostChoice): Fact[] {
  const computer = choice.kind === "computer";
  let connection = choice.local ? "This computer" : "Remote computer";
  if (choice.offline) connection = "Offline";
  else if (choice.disabled) connection = "Unavailable";
  return [
    computer ? ["Connection", connection] : ["Type", "Sandbox"],
    ["Platform", choice.qualifiers?.platform ?? null],
    ["Last seen", lastSeen(choice)],
    [
      "Configuration",
      choice.ownerLabel === choice.ownerKey ? null : choice.ownerLabel,
    ],
  ];
}

function actionHint(choice: HostChoice): string | null {
  if (
    choice.info?.mode === "stage" &&
    choice.sleeping &&
    !choice.disabled &&
    choice.consequence
  )
    return choice.info.stageWakeHint ?? choice.consequence;
  if (!choice.wakeLabel || !choice.info) return choice.consequence;
  return choice.info.mode === "wake" || choice.info.mode === "transfer"
    ? "Selecting this sandbox wakes it."
    : "Switching to this sandbox wakes it.";
}

function parts(value: string | null | undefined): string[] {
  return value?.split(" · ").filter(Boolean) ?? [];
}

/** Retain surface restrictions, duplicate qualifiers and composer facts once. */
function supplementary(
  choice: HostChoice,
  facts: Fact[],
  extra: string | null,
): string | null {
  const { info } = choice;
  const known = new Set([
    choice.ownerLabel,
    ...parts(choice.consequence),
    ...parts(info?.baseDetail),
    ...facts.flatMap(([, value]) => parts(value)),
  ]);
  const host = info?.host;
  if (extra && host?.sandbox) {
    const { summary } = host.sandbox;
    if (summary) {
      const size = sandboxSizeLabel(
        summary.cpus,
        summary.memoryMb,
        summary.grows ?? null,
      );
      for (const word of parts(size)) known.add(word);
    }
    for (const word of parts(hostChoiceWakeCost(host, host.sandbox)))
      known.add(word);
  }
  const notes = new Set(
    [...parts(choice.detail), ...parts(extra)].filter(
      (word) => !known.has(word),
    ),
  );
  if (info?.surfaceState.kind === "refused") notes.add(info.surfaceState.word);
  return [...notes].join(" · ") || null;
}

export function HostChoiceInfoContent(props: {
  readonly choice: HostChoice;
  readonly extra: string | null;
}): ReactNode {
  const { choice, extra } = props;
  const host = choice.info?.host;
  let facts: Fact[];
  if (!host) facts = inventoryFacts(choice);
  else if (host.sandbox) facts = sandboxFacts(host, host.sandbox);
  else facts = computerFacts(choice, host);
  const hint = actionHint(choice);
  const notes = supplementary(choice, facts, extra);
  const iconClass = "size-4 shrink-0 text-muted-foreground";
  let glyph = <Monitor aria-hidden className={iconClass} />;
  if (choice.kind !== "computer")
    glyph = <Box aria-hidden className={iconClass} />;
  else if (choice.local) glyph = <Laptop aria-hidden className={iconClass} />;
  return (
    <>
      <h2 className="mb-2 flex min-h-5 min-w-0 items-center gap-2 pe-7 text-ui-sm font-semibold wrap-anywhere">
        {glyph}
        {hostNameFromLabel(choice.name, choice.hostId)}
      </h2>
      <HostInfoFacts facts={facts} />
      {notes ? (
        <p className="mt-2 text-ui-xs wrap-anywhere text-muted-foreground">
          {notes}
        </p>
      ) : null}
      {hint ? (
        <p className="mt-2.5 flex items-start gap-2 border-t pt-2 text-ui-xs wrap-anywhere text-muted-foreground">
          {choice.kind !== "computer" && (
            <Moon
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 text-primary"
            />
          )}
          {hint}
        </p>
      ) : null}
    </>
  );
}

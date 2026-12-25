import {
  listTeamComputersViaHttp,
  type TeamComputer,
  type TeamComputerFailure,
} from "@traycer-clients/shared/host-client/team-computers";
import {
  mintTeamComputerInstallTokenViaHttp,
  type TeamComputerInstallTokenResult,
} from "@traycer-clients/shared/host-client/team-computer-install";
import { CLI_NPM_PACKAGE_NAME } from "@traycer-clients/shared/cli-install/package-manager-upgrade-command";
import { TEAM_TRANSFER_DISCLOSURE } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import { mayChangeConfiguration } from "@/components/settings/environment/configuration-source";
import { useDeadlineReached } from "@/hooks/use-deadline-reached";
import { formatClockTime } from "@/lib/relative-time";
import { onAccountLeft } from "../../auth/account-scope";
import type { AccountReads } from "../accountReads";
import { CopyRow, Group, MainButton, Note, Page, Row } from "../controls";
import type { Environment } from "../environments";
import { useSettings } from "../frame";
import { Held, useHeld, usePeek } from "../machine/cell";
import { fleetOf } from "../machine/fleet";
import { CLAIM_LABEL, ClaimComputer } from "./claimComputer";

/** A team's computers, or why they could not be read. */
export type TeamComputers =
  | { readonly kind: "read"; readonly computers: readonly TeamComputer[] }
  | { readonly kind: "refused"; readonly said: string };

function refusal(failure: TeamComputerFailure): string {
  switch (failure.kind) {
    case "unauthorized":
      return "Sign in again to manage this team's computers.";
    case "forbidden":
      return "Ask a team admin for permission to manage computers.";
    case "not-found":
      return "This computer or team is no longer available.";
    case "conflict":
      return "The computer changed. Refresh the list before choosing it again.";
    case "network-error":
      return "Could not reach Traycer. Refresh the list to check what changed.";
  }
}

const sample: TeamComputers = {
  kind: "read",
  computers: ["Studio Mac", "Build Mac"].map((hostName, index) => ({
    hostId: `sample-${index}`,
    environmentId: "sample",
    hostName,
    hostKind: "personal",
    sharingGeneration: 0,
    purgePending: false,
  })),
};

export async function readTeamComputers(
  account: AccountReads | null,
  environmentId: string,
): Promise<TeamComputers> {
  if (account === null) return sample;
  const bearer = account.bearer();
  const result =
    bearer === null
      ? ({ kind: "unauthorized" } as const)
      : await listTeamComputersViaHttp(
          account.authnBaseUrl,
          bearer,
          environmentId,
        );
  if (result.kind !== "ok") return { kind: "refused", said: refusal(result) };
  return {
    kind: "read",
    computers: result.hosts.filter((host) => host.hostKind === "personal"),
  };
}

/** The computers a team owns, to claim one or add another. */
export function TeamComputersGroup({
  team,
  role,
  read,
  refresh,
}: {
  team: Environment;
  role: Environment["role"];
  /** Null until the first answer. */
  read: TeamComputers | null;
  refresh: () => Promise<void>;
}) {
  const frame = useSettings();
  const { account } = frame;
  const environments = usePeek(fleetOf(frame.computer).environments);
  // The team's name in a command. Its environment's id would not work there.
  const handle =
    environments?.find((row) => row.environmentId === team.id)
      ?.providerHandle ?? null;
  const editable = mayChangeConfiguration(role);
  const claim = ({ hostId, hostName }: TeamComputer) => {
    if (account === null) return;
    frame.push({
      title: "Claim computer",
      body: (
        <ClaimComputer
          frame={frame}
          account={account}
          environmentId={team.id}
          computer={{ hostId, name: hostName }}
          onClaimed={() => void refresh()}
        />
      ),
    });
  };
  return (
    <Group title="Computers">
      {read === null ? (
        <Row label="Reading computers…" busy />
      ) : read.kind === "refused" ? (
        <Row
          label={read.said}
          value="Retry"
          chevron={false}
          onPress={() => void refresh()}
        />
      ) : read.computers.length === 0 ? (
        <Row label="This team has no computers." />
      ) : (
        read.computers.map((host) => (
          <Row
            key={host.hostId}
            label={host.hostName ?? "Unnamed computer"}
            detail={
              host.purgePending
                ? "Unavailable"
                : editable
                  ? CLAIM_LABEL
                  : undefined
            }
            symbol="desktopcomputer"
            disabled={host.purgePending || account === null}
            onPress={editable ? () => claim(host) : undefined}
          />
        ))
      )}
      {editable && handle !== null && (
        <Row
          label="Add a computer"
          symbol="plus"
          onPress={() =>
            frame.present({
              title: `Add a computer to ${team.label}`,
              detents: [1],
              body: (
                <AddTeamComputer
                  account={account}
                  environmentId={team.id}
                  handle={handle}
                />
              ),
            })
          }
        />
      )}
    </Group>
  );
}

const plain = /^[A-Za-z0-9_/-]+$/;
const quotedForShell = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
const quotedForPowerShell = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** A command as each kind of terminal takes it. */
function PerTerminal({ unix, windows }: { unix: string; windows: string }) {
  return (
    <>
      <Group title="macOS and Linux command">
        <CopyRow text={unix} />
      </Group>
      <Group title="Windows (PowerShell) command">
        <CopyRow text={windows} />
      </Group>
    </>
  );
}

function AddTeamComputer({
  account,
  environmentId,
  handle,
}: {
  account: AccountReads | null;
  environmentId: string;
  handle: string;
}) {
  const unix = plain.test(handle) ? handle : quotedForShell(handle);
  const windows = plain.test(handle) ? handle : quotedForPowerShell(handle);
  return (
    <Page>
      <Group title="The team will own this computer">
        {TEAM_TRANSFER_DISCLOSURE.map((line) => (
          <Row key={line} label={line} />
        ))}
      </Group>
      <Group title="Install the Traycer CLI first if needed">
        <CopyRow text={`npm install -g ${CLI_NPM_PACKAGE_NAME}`} />
      </Group>
      {unix === windows ? (
        <>
          <Group title="Run this on the computer">
            <CopyRow text={`traycer host install --team ${unix}`} />
          </Group>
          <Group title="Already installed? Run this on it">
            <CopyRow text={`traycer host use ${unix}`} />
          </Group>
        </>
      ) : (
        <>
          <Note>Run this on the computer.</Note>
          <PerTerminal
            unix={`traycer host install --team ${unix}`}
            windows={`traycer host install --team ${windows}`}
          />
          <Note>Already installed? Run this on it.</Note>
          <PerTerminal
            unix={`traycer host use ${unix}`}
            windows={`traycer host use ${windows}`}
          />
        </>
      )}
      <Unattended
        account={account}
        environmentId={environmentId}
        handle={handle}
      />
    </Page>
  );
}

interface Mint {
  readonly pending: boolean;
  readonly token: {
    readonly secret: string;
    readonly expiresAt: number;
  } | null;
  readonly failure: string | null;
  /** One was made before, so the button offers another. */
  readonly again: boolean;
}

const unminted: Mint = {
  pending: false,
  token: null,
  failure: null,
  again: false,
};
/** Each team's newest install token. It is a secret, so only in memory. */
const mints = new Held<ReadonlyMap<string, Mint>>(new Map());
onAccountLeft(() => mints.set(new Map()));

function mintFailure(
  result: Exclude<TeamComputerInstallTokenResult, { kind: "ok" }>,
): string {
  if (result.kind === "unauthorized")
    return "Sign in to create an install token.";
  if (result.kind === "refused") {
    if (result.code === "environment_not_found")
      return "You can't add computers to this team.";
    if (
      result.code === "environment_action_forbidden" ||
      result.code === "seat_without_write"
    )
      return "Ask a team admin for permission to add computers.";
  }
  return "Couldn't create the install token. Try again.";
}

async function mint(
  account: AccountReads,
  environmentId: string,
): Promise<void> {
  const held = mints.get().get(environmentId) ?? unminted;
  if (held.pending) return;
  const put = (next: Partial<Mint>) =>
    mints.set(
      new Map(mints.get()).set(environmentId, {
        ...unminted,
        again: held.again,
        ...next,
      }),
    );
  put({ pending: true });
  const bearer = account.bearer();
  const result =
    bearer === null
      ? ({ kind: "unauthorized" } as const)
      : await mintTeamComputerInstallTokenViaHttp(
          account.authnBaseUrl,
          bearer,
          environmentId,
        );
  // One that arrives after a sign-out is nobody's here.
  if (account.signal.aborted) return;
  put(
    result.kind === "ok"
      ? {
          token: { secret: result.token, expiresAt: result.expiresAt },
          again: true,
        }
      : { failure: mintFailure(result) },
  );
}

/** A computer nobody will sign in to takes a one-time token instead. */
function Unattended({
  account,
  environmentId,
  handle,
}: {
  account: AccountReads | null;
  environmentId: string;
  handle: string;
}) {
  const { pending, token, failure, again } =
    useHeld(mints).get(environmentId) ?? unminted;
  const expired = useDeadlineReached(token?.expiresAt ?? null);
  const live = expired ? null : token;
  const install = "traycer host install --team";
  return (
    <>
      <Group
        title="Set up without signing in"
        footer={
          live !== null
            ? `Works once. Expires at ${formatClockTime(live.expiresAt)}.`
            : expired
              ? "The install token expired. Create a new one to set up the computer."
              : "The token works once and expires after one hour."
        }
      >
        <Row
          label={
            live === null
              ? "Use a one-time token on a computer nobody will sign in to."
              : "Save the token in a private file on the computer, then run the command for its terminal below. No sign-in is needed there."
          }
        />
        {live !== null && <CopyRow text={live.secret} />}
        {failure !== null && (
          <Row label={failure} symbol="exclamationmark.circle" />
        )}
      </Group>
      {live !== null && (
        <PerTerminal
          unix={`${install} ${quotedForShell(handle)} < install-token.txt`}
          windows={`Get-Content install-token.txt | ${install} ${quotedForPowerShell(handle)}`}
        />
      )}
      <MainButton
        label={again ? "Create a new token" : "Create install token"}
        busy={pending}
        disabled={account === null}
        onPress={() => {
          if (account !== null) void mint(account, environmentId);
        }}
      />
    </>
  );
}

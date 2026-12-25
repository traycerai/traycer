import type { SFSymbol } from "expo-symbols";
import { useRef, useState } from "react";
import { Alert, FlatList, Linking, View } from "react-native";
import {
  readGithubPersonLink,
  unlinkGithubPerson,
  ConnectorRevisionConflictError,
} from "@traycer-clients/shared/environment/configuration-connectors";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import {
  GITHUB_ACCOUNT_COPY,
  GITHUB_CONNECT_COPY,
  githubUnlinkCost,
} from "@traycer/protocol/environment/connector-installs";
import {
  actionErrorFromStepUpError,
  type StepUpPromptPurpose,
} from "@/lib/auth/step-up-prompt";
import { StepUpRequiredError } from "@/lib/auth/step-up-flow";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import type { AccountReads } from "../accountReads";
import {
  Card,
  confirmDestructive,
  Group,
  Note,
  Page,
  Pending,
  Row,
  useListProps,
  useReading,
} from "../controls";
import { useBarButtons, useSettings } from "../frame";
import { stopSandboxOf, stopSignedInSandboxes } from "./sandboxStops";
import { requestStepUp, type StepUp } from "./stepUp";

const clients: Readonly<
  Record<string, { readonly label: string; readonly symbol: SFSymbol }>
> = {
  web: { label: "Web", symbol: "globe" },
  desktop: { label: "Desktop", symbol: "desktopcomputer" },
  cli: { label: "CLI", symbol: "terminal" },
  extension: { label: "Extension", symbol: "puzzlepiece.extension" },
  mobile: { label: "Mobile app", symbol: "iphone" },
  host: { label: "Host", symbol: "server.rack" },
  sandbox: { label: "Sandbox", symbol: "shippingbox" },
};
const unknownClient = {
  label: "Unknown client",
  symbol: "questionmark.circle",
} as const;

function ago(value: string): string {
  const at = Date.parse(value);
  if (Number.isNaN(at)) return "unknown";
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1_000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  return formatSettingsDate(at, true);
}

function describe(session: UserSessionListItem): string {
  const version = session.appVersion?.trim();
  const parts = [
    session.displayLabel?.trim(),
    session.platform?.trim(),
    version ? `App ${version}` : null,
    session.location?.trim(),
  ].filter(Boolean);
  const status = session.revoked
    ? session.revokedAt === null
      ? "Signed out"
      : `Signed out ${ago(session.revokedAt)}`
    : `Last seen ${ago(session.lastSeenAt)}`;
  return `${parts.join(" / ") || "Session details unavailable"}\nCreated ${ago(session.createdAt)} · ${status}`;
}

export function sortSessions(
  sessions: readonly UserSessionListItem[],
): readonly UserSessionListItem[] {
  return [...sessions].sort((left, right) =>
    left.current === right.current
      ? Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt)
      : left.current
        ? -1
        : 1,
  );
}

export function Sessions() {
  const { account } = useSettings();
  if (account === null)
    return (
      <Page>
        <Note>Sign in to see your sessions.</Note>
      </Page>
    );
  return <SignedIn account={account} />;
}

function SignedIn({ account }: { account: AccountReads }) {
  const frame = useSettings();
  const list = useListProps();
  const reading = useReading("sessions", account.sessions);
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<readonly string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const verified = useRef<StepUp | null>(null);
  const sessions = sortSessions(reading.data ?? []).filter(
    ({ familyId }) => !gone.includes(familyId),
  );
  const mayStopSandboxes =
    reading.data === null ||
    sessions.some((row) => row.clientKind === "sandbox" && !row.revoked);

  async function verify(purpose: StepUpPromptPurpose) {
    const { user } = await account.user();
    verified.current = await requestStepUp(
      frame,
      account,
      purpose,
      !!user.email?.trim(),
      mayStopSandboxes,
    );
    return verified.current.token;
  }

  async function revoke(session: UserSessionListItem, token: string | null) {
    const answer = await account.revokeSession(session.familyId, token);
    switch (answer.kind) {
      case "ok":
        return;
      case "sandbox":
        await stopSandboxOf(account, answer.hostId);
        // It stays listed for a moment after its stop is recorded.
        setGone((held) => [...held, session.familyId]);
        return;
      case "step-up-required":
        throw new StepUpRequiredError();
      case "not-found":
        throw new Error("This session is no longer available.");
      case "unauthorized":
        throw new Error("Sign in again to try that.");
      case "network-error":
        throw new Error("Couldn't reach Traycer to sign out this session.");
    }
  }

  async function run(key: string, action: () => Promise<void>) {
    if (busy !== null) return;
    setError(null);
    setBusy(key);
    try {
      await action();
    } catch (caught) {
      setError(actionErrorFromStepUpError(caught));
    } finally {
      setBusy(null);
    }
  }

  const signOut = (session: UserSessionListItem) =>
    run(session.familyId, async () => {
      const held = verified.current;
      const token =
        held !== null && held.expiresAt > Date.now() ? held.token : null;
      try {
        await revoke(session, token);
      } catch (caught) {
        if (!(caught instanceof StepUpRequiredError)) throw caught;
        verified.current = null;
        await revoke(session, await verify("session-revoke"));
      }
      if (session.current) frame.signOut();
      else await reading.refresh();
    });

  const confirmSignOut = (session: UserSessionListItem) =>
    confirmDestructive({
      title: `Sign out ${session.displayLabel?.trim() || "this session"}?`,
      message:
        session.clientKind === "sandbox"
          ? "This stops the sandbox."
          : session.current
            ? "You’ll need to sign in again on this phone."
            : "It will need to sign in again.",
      action: "Sign out",
      onConfirm: () => void signOut(session),
    });

  const signOutEverywhere = () =>
    run("all", async () => {
      const token = await verify("global-revoke");
      const running = await stopSignedInSandboxes(account);
      const answer = await account.revokeAllSessions(token);
      if (answer.kind !== "ok")
        throw new Error(
          answer.kind === "step-up-required"
            ? "Verification expired. Try again."
            : answer.kind === "unauthorized"
              ? "Sign in again to try that."
              : "Couldn't reach Traycer to sign out everywhere.",
        );
      frame.signOut();
      if (running === null || running.length > 0)
        Alert.alert(
          "Sandboxes may still be running",
          running === null
            ? "Sign in again to check."
            : `${running.join(", ")}. Sign in again to stop them.`,
        );
    });

  useBarButtons("right", [
    {
      label: "Sign out everywhere",
      symbol: "ellipsis",
      disabled: busy !== null,
      onPress: () => undefined,
      menu: [
        {
          label: "Sign out everywhere",
          symbol: "rectangle.portrait.and.arrow.right",
          checked: false,
          destructive: true,
          disabled: busy !== null,
          onPress: () => void signOutEverywhere(),
        },
      ],
    },
  ]);

  return (
    <FlatList
      {...list}
      data={sessions}
      keyExtractor={(session) => session.familyId}
      refreshing={reading.loading && reading.data !== null}
      onRefresh={() => void reading.refresh()}
      ListHeaderComponent={
        <View style={{ gap: 26, paddingBottom: 14 }}>
          <GithubPerson account={account} />
          {error !== null && (
            <Group>
              <Row
                label={error}
                symbol="exclamationmark.shield"
                chevron={false}
                onPress={
                  error.includes("/_/sessions")
                    ? () => void Linking.openURL(error)
                    : undefined
                }
              />
            </Group>
          )}
          <Note>
            Browser, desktop, CLI, extension, host, and sandbox access for this
            account.
          </Note>
        </View>
      }
      ListEmptyComponent={
        reading.data === null ? (
          <Pending label="your sessions" reading={reading} />
        ) : (
          <Note>No signed-in sessions found.</Note>
        )
      }
      renderItem={({ item, index }) => {
        const { label, symbol } = clients[item.clientKind] ?? unknownClient;
        return (
          <Card first={index === 0} last={index === sessions.length - 1}>
            <Row
              label={item.current ? `This session · ${label}` : label}
              detail={describe(item)}
              symbol={symbol}
              value={item.revoked ? undefined : "Sign out"}
              busy={busy === item.familyId}
              disabled={
                item.revoked || (busy !== null && busy !== item.familyId)
              }
              chevron={false}
              onPress={item.revoked ? undefined : () => confirmSignOut(item)}
            />
          </Card>
        );
      }}
    />
  );
}

/** The person's own GitHub link; nothing while they have none. */
function GithubPerson({ account }: { account: AccountReads }) {
  const reading = useReading("github", () =>
    readGithubPersonLink(account.cloud, account.signal),
  );
  const [state, setState] = useState<{
    readonly busy: boolean;
    readonly error: string | null;
  }>({ busy: false, error: null });
  const link = reading.data;
  if (link === null && !reading.failed) return null;
  if (link === null)
    return (
      <Group title="GitHub for bots and sandboxes">
        <Row
          label="Couldn't load your GitHub account."
          detail="Try again"
          symbol="arrow.clockwise"
          chevron={false}
          onPress={() => void reading.refresh()}
        />
      </Group>
    );
  const { login, version, environments } = link;
  async function unlink() {
    setState({ busy: true, error: null });
    try {
      await unlinkGithubPerson(account.cloud, version);
      setState({ busy: false, error: null });
    } catch (caught) {
      setState({
        busy: false,
        error:
          caught instanceof ConnectorRevisionConflictError
            ? GITHUB_CONNECT_COPY.changed
            : GITHUB_CONNECT_COPY.unlinkFailed,
      });
    }
    await reading.refresh();
  }
  return (
    <Group
      title="GitHub for bots and sandboxes"
      footer={state.error ?? undefined}
    >
      <Row
        label={login === null ? GITHUB_ACCOUNT_COPY.account : `@${login}`}
        symbol="link"
      />
      <Row
        label={GITHUB_ACCOUNT_COPY.confirmUnlink}
        destructive
        busy={state.busy}
        onPress={() =>
          confirmDestructive({
            title:
              login === null
                ? GITHUB_ACCOUNT_COPY.unlinkTitle
                : GITHUB_ACCOUNT_COPY.unlinkTitleFor(login),
            message: githubUnlinkCost(environments),
            action: GITHUB_ACCOUNT_COPY.confirmUnlink,
            onConfirm: () => void unlink(),
          })
        }
      />
    </Group>
  );
}

import { useQueryClient } from "@tanstack/react-query";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import type { ReactNode } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import {
  Archive,
  Box,
  Clock,
  Globe,
  HelpCircle,
  LogOut,
  Monitor,
  Server,
  ShieldAlert,
  TabletSmartphone,
  Terminal,
} from "lucide-react";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  type RevokedUserSession,
  type RevokeUserSessionInput,
  useAuthRevokeUserSession,
} from "@/hooks/auth/use-revoke-user-session-mutation";
import { useAuthRevokeAllSessions } from "@/hooks/auth/use-revoke-all-sessions-mutation";
import { useAuthFetchUserSessions } from "@/hooks/auth/use-user-sessions-query";
import {
  isStepUpRequiredError,
  runStepUpProtectedAction,
  type StepUpCredential,
} from "@/lib/auth/step-up-flow";
import { StepUpChallengeDialog } from "@/components/auth/step-up-challenge-dialog";
import {
  actionErrorFromStepUpError,
  StepUpCanceledError,
  StepUpSignInAgainError,
  type StepUpPromptPurpose,
  type StepUpPromptRequest,
} from "@/lib/auth/step-up-prompt";
import { dashboardUrl } from "@/lib/auth/platform-base-url";
import { useHostBinding } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import {
  isSandboxSession,
  warnSandboxesStillRunning,
} from "@/lib/sandboxes/stop-session-sandboxes";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { cn } from "@/lib/utils";
import { useRunnerHost } from "@/providers/use-runner-host";
import { savedEmailOrNull, useAuthStore } from "@/stores/auth/auth-store";

interface SessionMutation {
  readonly isPending: boolean;
  readonly mutateAsync: (
    input: RevokeUserSessionInput,
  ) => Promise<RevokedUserSession>;
}

interface SessionSignOut {
  readonly session: UserSessionListItem;
  readonly mutation: SessionMutation;
  /** As listed when the confirm opened: a refresh behind it changes nothing. */
  readonly computers: readonly string[] | null;
}

const computerNames = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * The computers that sign out with this session because it set them up, by
 * name; `null` when the server doesn't say which.
 */
function computersSetUpBy(
  session: UserSessionListItem,
  sessions: readonly UserSessionListItem[],
): readonly string[] | null {
  // These set no computer up.
  if (session.clientKind === "host" || session.clientKind === "sandbox") {
    return [];
  }
  if (session.setUpBy === undefined) return null;
  return sessions
    .filter(({ setUpBy, revoked }) => setUpBy === session.familyId && !revoked)
    .map(
      ({ displayLabel }) => presentText(displayLabel) ?? "an unnamed computer",
    );
}

function alsoSignsOutLine(computers: readonly string[] | null): string {
  if (computers === null) {
    return "This also signs out any computer this session set up. To use that computer again, sign in to Traycer on it.";
  }
  const [it, them] =
    computers.length === 1 ? ["it", "it"] : ["each of them", "them"];
  return `This also signs out ${computerNames.format(computers)}, because this session set ${them} up. To use ${them} again, sign in to Traycer on ${it}.`;
}

function sessionClientLabel(session: UserSessionListItem): string {
  switch (session.clientKind) {
    case "web":
      return "Web";
    case "desktop":
      return "Desktop";
    case "cli":
      return "CLI";
    case "extension":
      return "Retired IDE extension";
    case "mobile":
      return "Mobile app";
    case "host":
      return "Host";
    case "sandbox":
      return "Sandbox";
    default:
      return "Unknown client";
  }
}

function presentText(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function sessionDisplayLine(session: UserSessionListItem): string {
  const version = presentText(session.appVersion);
  const parts = [
    presentText(session.displayLabel),
    presentText(session.platform),
    version === null ? null : `App ${version}`,
    // Coarse place is the strongest "is this me?" signal on the row.
    presentText(session.location),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? "Session details unavailable" : parts.join(" / ");
}

function formatRelativeTime(value: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return "unknown";
  }
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1_000));
  if (seconds < 60) {
    return "just now";
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  }
  const hours = Math.round(minutes / 60);
  if (hours < 24) {
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  const days = Math.round(hours / 24);
  if (days < 30) {
    return days === 1 ? "1 day ago" : `${days} days ago`;
  }
  return formatSettingsDate(timestamp, true);
}

function sessionStatusLine(session: UserSessionListItem): string {
  if (session.revoked) {
    return session.revokedAt === null
      ? "Signed out"
      : `Signed out ${formatRelativeTime(session.revokedAt)}`;
  }
  return `Last seen ${formatRelativeTime(session.lastSeenAt)}`;
}

function sessionTimelineLine(
  session: UserSessionListItem,
  pending: boolean,
): string {
  const created = `Created ${formatRelativeTime(session.createdAt)}`;
  const status = pending ? "Signing out" : sessionStatusLine(session);
  return `${created} · ${status}`;
}

function sortSessions(
  sessions: readonly UserSessionListItem[],
): readonly UserSessionListItem[] {
  return [...sessions].sort((left, right) => {
    if (left.current !== right.current) {
      return left.current ? -1 : 1;
    }
    return Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt);
  });
}

function sessionIcon(session: UserSessionListItem): ReactNode {
  const className = "size-4";
  switch (session.clientKind) {
    case "web":
      return <Globe className={className} aria-hidden />;
    case "desktop":
      return <Monitor className={className} aria-hidden />;
    case "cli":
      return <Terminal className={className} aria-hidden />;
    case "extension":
      return <Archive className={className} aria-hidden />;
    case "mobile":
      return <TabletSmartphone className={className} aria-hidden />;
    case "host":
      return <Server className={className} aria-hidden />;
    case "sandbox":
      return <Box className={className} aria-hidden />;
    default:
      return <HelpCircle className={className} aria-hidden />;
  }
}

export function DevicesSessionsPanel() {
  const queryClient = useQueryClient();
  const signedIn = useAuthStore((s) => s.status === "signed-in");
  const hasSavedEmail = useAuthStore(
    (s) => savedEmailOrNull(s.profile?.email) !== null,
  );
  const runnerHost = useRunnerHost();
  const openLink = useOpenLink();
  const binding = useHostBinding();
  const query = useAuthFetchUserSessions();
  const revokeAllSessions = useAuthRevokeAllSessions();
  const [actionError, setActionError] = useState<string | null>(null);
  const [stepUpPrompt, setStepUpPrompt] = useState<StepUpPromptRequest | null>(
    null,
  );
  const [activeSessionFamilyId, setActiveSessionFamilyId] = useState<
    string | null
  >(null);
  const [confirming, setConfirming] = useState<SessionSignOut | null>(null);
  const stepUpPromptIdRef = useRef(0);
  const stepUpCredentialRef = useRef<StepUpCredential | null>(null);
  const listed = query.data?.sessions;
  const sessions = useMemo(
    () => (listed === undefined ? null : sortSessions(listed)),
    [listed],
  );
  // An unread list may hold one, and the sign-out reads it afresh.
  const mayStopSandboxes = sessions === null || sessions.some(isSandboxSession);
  // `null` is a sign-in the server has not confirmed: nothing was read.
  const failed = (query.isError || query.data === null) && !query.isFetching;
  const actionBusy =
    activeSessionFamilyId !== null ||
    revokeAllSessions.isPending ||
    stepUpPrompt !== null;

  const requestStepUpCredential = useCallback(
    (purpose: StepUpPromptPurpose): Promise<StepUpCredential> => {
      const id = stepUpPromptIdRef.current + 1;
      stepUpPromptIdRef.current = id;
      return new Promise((resolve, reject) => {
        setStepUpPrompt({ id, purpose, resolve, reject });
      });
    },
    [],
  );

  const handleStepUpVerified = useCallback(
    (credential: StepUpCredential) => {
      if (stepUpPrompt === null) {
        return;
      }
      stepUpPrompt.resolve(credential);
      setStepUpPrompt(null);
    },
    [stepUpPrompt],
  );

  const handleStepUpCanceled = useCallback(() => {
    if (stepUpPrompt === null) {
      return;
    }
    stepUpPrompt.reject(new StepUpCanceledError());
    setStepUpPrompt(null);
  }, [stepUpPrompt]);

  // No saved address, so no code: the web Sessions page takes it from here,
  // where the person signs in again and signs the session out.
  const handleSignInAgain = useCallback(() => {
    if (stepUpPrompt === null) {
      return;
    }
    stepUpPrompt.reject(new StepUpSignInAgainError());
    setStepUpPrompt(null);
    const sessionsUrl = dashboardUrl(runnerHost.signInUrl, "/_/sessions");
    // The browser didn't open: the address still gets the person there.
    openLink(sessionsUrl, "account", null).catch(() => {
      setActionError(
        `Open ${sessionsUrl} in your browser to finish signing out.`,
      );
    });
  }, [openLink, runnerHost.signInUrl, stepUpPrompt]);

  const handleRevokeSession = useCallback(
    async (
      session: UserSessionListItem,
      mutation: SessionMutation,
    ): Promise<void> => {
      if (activeSessionFamilyId !== null || binding === null) {
        return;
      }
      setActionError(null);
      setActiveSessionFamilyId(session.familyId);
      const revocation = binding.auth.prepareSessionRevocation(
        session.familyId,
      );
      try {
        const response = await runStepUpProtectedAction({
          getCredential: () => stepUpCredentialRef.current,
          setCredential: (credential) => {
            stepUpCredentialRef.current = credential;
          },
          requestCredential: () => requestStepUpCredential("session-revoke"),
          action: (useStepUpCredential) =>
            mutation.mutateAsync({
              familyId: session.familyId,
              useStepUpCredential,
              isCurrent: revocation.isCurrent,
            }),
          nowMs: () => Date.now(),
        });
        if (response.familyId === session.familyId) revocation.confirmRevoked();
        if (session.current)
          await useSignOutConfirmStore
            .getState()
            .signOut(queryClient, revocation.finishSignOut);
      } catch (error) {
        setActionError(actionErrorFromStepUpError(error));
      } finally {
        setActiveSessionFamilyId(null);
      }
    },
    [activeSessionFamilyId, binding, queryClient, requestStepUpCredential],
  );

  const handleSignOut = useCallback(
    async (
      session: UserSessionListItem,
      mutation: SessionMutation,
    ): Promise<void> => {
      const computers = computersSetUpBy(session, sessions ?? []);
      if (computers?.length === 0) {
        return handleRevokeSession(session, mutation);
      }
      setConfirming({ session, mutation, computers });
    },
    [handleRevokeSession, sessions],
  );

  const handleRevokeAll = useCallback(async (): Promise<void> => {
    if (binding === null || revokeAllSessions.isPending) {
      return;
    }
    setActionError(null);
    const revocation = binding.auth.prepareSessionRevocation(null);
    const revokeAll = async () => {
      await requestStepUpCredential("global-revoke");
      return revokeAllSessions.mutateAsync(revocation.isCurrent);
    };
    try {
      const { sandboxesStillRunning } = await revokeAll().catch(
        (error: unknown) => {
          if (!isStepUpRequiredError(error)) throw error;
          return revokeAll();
        },
      );
      revocation.confirmRevoked();
      await useSignOutConfirmStore
        .getState()
        .signOut(queryClient, revocation.finishSignOut);
      // The account's toasts go with it, so only one shown now stays.
      warnSandboxesStillRunning(sandboxesStillRunning);
    } catch (error) {
      setActionError(actionErrorFromStepUpError(error));
    }
  }, [binding, queryClient, requestStepUpCredential, revokeAllSessions]);

  return (
    <>
      <SettingsPanelShell
        title="Sessions"
        description="Review where your account is signed in and remove access you no longer recognize."
      >
        <div className="flex flex-col">
          <div className="flex flex-col gap-3 border-b border-border/60 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="text-ui font-medium">Signed-in sessions</h2>
              <p className="text-ui-sm text-muted-foreground">
                To rename or remove a computer, open{" "}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  onClick={() => navigateToSettingsSection("host")}
                >
                  Hosts
                </Button>
                .
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!signedIn || actionBusy}
              onClick={() => void handleRevokeAll()}
            >
              <LogOut className="size-3.5" />
              Sign out everywhere
              {revokeAllSessions.isPending ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant="orbit"
                />
              ) : null}
            </Button>
          </div>

          <DevicesSessionsBody
            signedIn={signedIn}
            failed={failed}
            onRetry={() => void query.refetch()}
            sessions={sessions}
            actionBusy={actionBusy}
            activeSessionFamilyId={activeSessionFamilyId}
            actionError={actionError}
            onRevokeSession={handleSignOut}
          />
        </div>
      </SettingsPanelShell>
      {confirming === null ? null : (
        <ConfirmDestructiveDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          title="Sign out this session?"
          description={alsoSignsOutLine(confirming.computers)}
          cascadeSummary={null}
          actionLabel="Sign out"
          isPending={false}
          blockedReason={null}
          onConfirm={() => {
            setConfirming(null);
            void handleRevokeSession(confirming.session, confirming.mutation);
          }}
        />
      )}
      <StepUpChallengeDialog
        request={stepUpPrompt}
        hasSavedEmail={hasSavedEmail}
        mayStopSandboxes={mayStopSandboxes}
        onVerified={handleStepUpVerified}
        onCancel={handleStepUpCanceled}
        onSignInAgain={handleSignInAgain}
      />
    </>
  );
}

function DevicesSessionsBody(props: {
  readonly signedIn: boolean;
  readonly failed: boolean;
  readonly onRetry: () => void;
  /** The last list read, which a failed refresh keeps; `null` with none. */
  readonly sessions: readonly UserSessionListItem[] | null;
  readonly actionBusy: boolean;
  readonly activeSessionFamilyId: string | null;
  readonly actionError: string | null;
  readonly onRevokeSession: (
    session: UserSessionListItem,
    mutation: SessionMutation,
  ) => Promise<void>;
}) {
  if (!props.signedIn) {
    return (
      <div className="px-5 py-6 text-ui-sm text-muted-foreground">
        Sign in to see your sessions.
      </div>
    );
  }
  if (props.sessions === null) {
    return !props.failed ? (
      <DevicesSessionsSkeleton />
    ) : (
      <div className="px-5 py-6">
        <TeamReadFailed
          message="Couldn't read your sessions."
          onRetry={props.onRetry}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {props.failed ? (
        <div className="border-b border-border/60 px-5 py-3">
          <TeamReadFailed
            message="Couldn't refresh your sessions."
            onRetry={props.onRetry}
          />
        </div>
      ) : null}
      {props.actionError === null ? null : (
        <div
          className="flex items-start gap-3 border-b border-warning/20 bg-warning/10 px-5 py-3 text-ui-sm text-warning-foreground"
          role="alert"
        >
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <span>{props.actionError}</span>
        </div>
      )}
      {props.sessions.length === 0 ? (
        <div className="px-5 py-6 text-ui-sm text-muted-foreground">
          No signed-in sessions found.
        </div>
      ) : (
        <ul className="divide-y divide-border/60">
          {props.sessions.map((session) => (
            <SessionRow
              key={session.familyId}
              session={session}
              actionBusy={props.actionBusy}
              activeSessionFamilyId={props.activeSessionFamilyId}
              onRevokeSession={props.onRevokeSession}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function DevicesSessionsSkeleton() {
  return (
    <div className="space-y-3 px-5 py-5">
      <Skeleton className="h-6 w-full max-w-96" />
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

function SessionRow(props: {
  readonly session: UserSessionListItem;
  readonly actionBusy: boolean;
  readonly activeSessionFamilyId: string | null;
  readonly onRevokeSession: (
    session: UserSessionListItem,
    mutation: SessionMutation,
  ) => Promise<void>;
}) {
  const { session } = props;
  const mutation = useAuthRevokeUserSession(session.familyId);
  const pending =
    mutation.isPending || props.activeSessionFamilyId === session.familyId;
  const disabled = session.revoked || (props.actionBusy && !pending);
  return (
    <li
      className={cn(
        "flex min-w-0 flex-col gap-4 px-5 py-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between",
        session.revoked && "bg-foreground/3 text-muted-foreground",
      )}
    >
      <div className="flex min-w-0 flex-1 gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-foreground/8 text-muted-foreground">
          {sessionIcon(session)}
        </div>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ui-sm font-medium text-foreground">
              {session.current ? "This session" : "Session"}
            </span>
            <Badge variant="outline">{sessionClientLabel(session)}</Badge>
            {session.revoked ? <Badge variant="muted">Signed out</Badge> : null}
          </div>
          <p className="wrap-anywhere text-ui-sm text-muted-foreground">
            {sessionDisplayLine(session)}
          </p>
          <p className="min-w-0 wrap-anywhere text-ui-xs text-muted-foreground">
            <Clock className="mr-1.5 inline size-3.5 align-text-bottom" />
            {sessionTimelineLine(session, pending)}
          </p>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="max-w-full"
        disabled={disabled}
        onClick={() => void props.onRevokeSession(session, mutation)}
      >
        <LogOut className="size-3.5" />
        Sign out
        {pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant="orbit"
          />
        ) : null}
      </Button>
    </li>
  );
}

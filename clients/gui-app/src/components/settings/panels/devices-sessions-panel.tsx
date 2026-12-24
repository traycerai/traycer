import { useQueryClient } from "@tanstack/react-query";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import type { ReactNode } from "react";
import { useCallback, useMemo, useRef, useState } from "react";
import type {
  RevokeUserSessionResponse,
  UserSessionListItem,
} from "@traycer/protocol/auth/devices-sessions";
import {
  Clock,
  Globe,
  HelpCircle,
  LogOut,
  Monitor,
  Search,
  Server,
  ShieldAlert,
  Smartphone,
  TabletSmartphone,
  Terminal,
} from "lucide-react";
import { GithubPersonSection } from "@/components/settings/panels/github-person-section";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { HostSettingsDisclosure } from "./host-settings-disclosure";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NoMatchState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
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
import { resolvePlatformBaseUrl } from "@/lib/auth/platform-base-url";
import { useHostBinding } from "@/lib/host";
import { useOpenLink } from "@/lib/links/open-link";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import { cn } from "@/lib/utils";
import { useRunnerHost } from "@/providers/use-runner-host";
import { savedEmailOrNull, useAuthStore } from "@/stores/auth/auth-store";

interface SessionMutation {
  readonly isPending: boolean;
  readonly mutateAsync: (
    input: RevokeUserSessionInput,
  ) => Promise<RevokeUserSessionResponse>;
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
      return "Extension";
    case "mobile":
      return "Mobile app";
    case "host":
      return "Host";
    default:
      return "Unknown client";
  }
}

function presentText(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** What is known of a session besides its name, or `null` for nothing. */
function sessionDisplayLine(session: UserSessionListItem): string | null {
  const version = presentText(session.appVersion);
  const parts = [
    presentText(session.platform),
    version === null ? null : `App ${version}`,
    // Coarse place is the strongest "is this me?" signal on the row.
    presentText(session.location),
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/** Enough of a session's own id to tell two unnamed ones apart. */
function sessionReference(session: UserSessionListItem): string {
  return session.familyId.replace(/[^a-z0-9]/gi, "").slice(-4);
}

/** The computer or browser it is on; its reference where neither is known. */
function sessionTitle(session: UserSessionListItem): string {
  return (
    presentText(session.displayLabel) ??
    `Unnamed session ${sessionReference(session)}`
  );
}

/** The day alone names many sessions, so the time is said with it. */
function createdAtText(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp)
    ? "Created at an unknown time"
    : `Created ${formatSettingsDate(timestamp, true)}`;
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
  const created = createdAtText(session.createdAt);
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
      return <Smartphone className={className} aria-hidden />;
    case "mobile":
      // Deliberately NOT `Smartphone`: the extension already owns that glyph,
      // and two client kinds sharing one icon in the same list is worse than
      // either choice on its own.
      return <TabletSmartphone className={className} aria-hidden />;
    case "host":
      return <Server className={className} aria-hidden />;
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
  const stepUpPromptIdRef = useRef(0);
  const stepUpCredentialRef = useRef<StepUpCredential | null>(null);
  const sessions = useMemo(
    () => sortSessions(query.data?.sessions ?? []),
    [query.data?.sessions],
  );
  const signedOutSessions = sessions.filter((session) => session.revoked);
  const loading = query.isPending && query.fetchStatus !== "idle";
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
    const sessionsUrl = `${resolvePlatformBaseUrl(runnerHost.signInUrl)}/_/sessions`;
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

  const signOutAllRef = useRef<HTMLButtonElement>(null);
  const handleRevokeAll = useCallback(async (): Promise<void> => {
    if (binding === null || revokeAllSessions.isPending) {
      return;
    }
    setActionError(null);
    const revocation = binding.auth.prepareSessionRevocation(null);
    try {
      await requestStepUpCredential("global-revoke");
      try {
        await revokeAllSessions.mutateAsync(revocation.isCurrent);
      } catch (error) {
        if (!isStepUpRequiredError(error)) {
          throw error;
        }
        await requestStepUpCredential("global-revoke");
        await revokeAllSessions.mutateAsync(revocation.isCurrent);
      }
      revocation.confirmRevoked();
      await useSignOutConfirmStore
        .getState()
        .signOut(queryClient, revocation.finishSignOut);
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
        {/* Focusable, so the keyboard stays here when a section leaves. */}
        <div
          role="group"
          aria-label="Sessions"
          tabIndex={-1}
          className="flex flex-col outline-none"
        >
          <GithubPersonSection />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border/60 px-5 py-4">
            <div className="min-w-0 space-y-1">
              <h2 className="text-ui font-medium">Signed-in sessions</h2>
              <p className="wrap-anywhere text-ui-xs text-muted-foreground">
                Browser, desktop, CLI, extension, and host access for this
                account.
              </p>
            </div>
            {/* The action sits after the list, beside what it costs. */}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!signedIn}
              onClick={() => {
                signOutAllRef.current?.scrollIntoView({ block: "center" });
                signOutAllRef.current?.focus({ preventScroll: true });
              }}
            >
              Go to Sign out everywhere
            </Button>
          </div>

          <DevicesSessionsBody
            signedIn={signedIn}
            loading={loading}
            isError={query.isError}
            sessions={sessions.filter((session) => !session.revoked)}
            actionBusy={actionBusy}
            activeSessionFamilyId={activeSessionFamilyId}
            actionError={actionError}
            onRevokeSession={handleRevokeSession}
          />
          <div className="flex flex-col gap-3 border-t border-border/60 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="min-w-0 text-ui-xs text-muted-foreground">
              Signs out every session on this account, this one included.
            </p>
            <Button
              ref={signOutAllRef}
              type="button"
              variant="destructive"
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
          {signedIn && signedOutSessions.length > 0 ? (
            <div className="border-t border-border/60">
              <HostSettingsDisclosure
                label={`Signed out · ${signedOutSessions.length}`}
                defaultOpen={false}
              >
                <ul className="-mx-5 -my-4 divide-y divide-border/60">
                  {signedOutSessions.map((session) => (
                    <SessionRow
                      key={session.familyId}
                      session={session}
                      actionBusy={actionBusy}
                      activeSessionFamilyId={activeSessionFamilyId}
                      onRevokeSession={handleRevokeSession}
                    />
                  ))}
                </ul>
              </HostSettingsDisclosure>
            </div>
          ) : null}
        </div>
      </SettingsPanelShell>
      <StepUpChallengeDialog
        request={stepUpPrompt}
        hasSavedEmail={hasSavedEmail}
        onVerified={handleStepUpVerified}
        onCancel={handleStepUpCanceled}
        onSignInAgain={handleSignInAgain}
      />
    </>
  );
}

/** A list this long is searched rather than read. */
const SEARCHABLE_SESSIONS = 10;

/** By what a row shows: its name, its kind of app, and its details. */
function sessionMatches(session: UserSessionListItem, query: string): boolean {
  return [
    sessionTitle(session),
    sessionClientLabel(session),
    sessionDisplayLine(session) ?? "",
  ].some((text) => text.toLowerCase().includes(query.trim().toLowerCase()));
}

function DevicesSessionsBody(props: {
  readonly signedIn: boolean;
  readonly loading: boolean;
  readonly isError: boolean;
  readonly sessions: readonly UserSessionListItem[];
  readonly actionBusy: boolean;
  readonly activeSessionFamilyId: string | null;
  readonly actionError: string | null;
  readonly onRevokeSession: (
    session: UserSessionListItem,
    mutation: SessionMutation,
  ) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const shown = props.sessions.filter((session) =>
    sessionMatches(session, query),
  );
  if (!props.signedIn) {
    return (
      <div className="px-5 py-6 text-ui-sm text-muted-foreground">
        Sign in to see your sessions.
      </div>
    );
  }
  if (props.loading) {
    return <DevicesSessionsSkeleton />;
  }
  if (props.isError) {
    return (
      <div className="flex items-start gap-3 px-5 py-6 text-ui-sm text-destructive">
        <ShieldAlert className="mt-0.5 size-4 shrink-0" />
        <span>Couldn&apos;t load your sessions. Retrying…</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col">
      {props.actionError === null ? null : (
        <div
          className="flex items-start gap-3 border-b border-warning/20 bg-warning/10 px-5 py-3 text-ui-sm text-warning-foreground"
          role="alert"
        >
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <span>{props.actionError}</span>
        </div>
      )}
      {props.sessions.length > SEARCHABLE_SESSIONS || query !== "" ? (
        <div className="relative border-b border-border/60 px-5 py-3">
          <Search
            aria-hidden
            className="pointer-events-none absolute start-8 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search sessions"
            placeholder="Search by name, app or place"
            className="ps-9"
          />
        </div>
      ) : null}
      {props.sessions.length === 0 ? (
        <div className="px-5 py-6 text-ui-sm text-muted-foreground">
          No signed-in sessions found.
        </div>
      ) : null}
      {props.sessions.length > 0 && shown.length === 0 ? (
        <NoMatchState
          things="sessions"
          query={query}
          note={null}
          onClear={() => setQuery("")}
          size="inline"
          testId={undefined}
        />
      ) : null}
      {shown.length === 0 ? null : (
        <ul className="divide-y divide-border/60">
          {shown.map((session) => (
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
  const details = sessionDisplayLine(session);
  const disabled = props.actionBusy && !pending;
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
              {sessionTitle(session)}
            </span>
            {session.current ? (
              <Badge variant="info">This session</Badge>
            ) : null}
            <Badge variant="outline">{sessionClientLabel(session)}</Badge>
            {session.revoked ? <Badge variant="muted">Signed out</Badge> : null}
          </div>
          {details === null ? null : (
            <p className="wrap-anywhere text-ui-sm text-muted-foreground">
              {details}
            </p>
          )}
          <p className="min-w-0 wrap-anywhere text-ui-xs text-muted-foreground">
            <Clock className="mr-1.5 inline size-3.5 align-text-bottom" />
            {sessionTimelineLine(session, pending)}
          </p>
        </div>
      </div>
      {session.revoked ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-w-full"
          disabled={disabled}
          aria-label={`Sign out ${sessionTitle(session)}`}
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
      )}
    </li>
  );
}

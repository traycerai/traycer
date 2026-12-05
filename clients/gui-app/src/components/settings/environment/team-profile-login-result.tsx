import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  ProviderId,
  ProviderProfile,
  ProviderProfileAccentColor,
} from "@traycer/protocol/host/provider-schemas";
import {
  alreadySignedInAsText,
  signedInAsText,
  differentAccountText,
  profileNotChangedText,
  REMOVED_PROFILE_PIN_TEXT,
  SIGN_IN_UNPROVEN_TEXT,
} from "@/components/providers/profile-sync-copy";
import {
  ProviderLoginRefusalAction,
  ProviderLoginRefusalMessage,
} from "@/components/providers/provider-login-refusal";
import { providerLoginRetryLabel } from "@/lib/providers/provider-login-retry-label";
import { teamSignInRefusalText } from "./team-profile-login-copy";
import { Button } from "@/components/ui/button";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { DialogFooter } from "@/components/ui/dialog";
import { useTeamProfileColor } from "@/hooks/environment/team/use-team-profile-color";
import { PROVIDER_STATE_UNREADABLE_COPY } from "@/lib/providers/provider-settings-unreadable-error";
import type { SignInRecordingEnd } from "@/hooks/providers/use-providers-await-login-mutation";
import type { ProviderTargetLoginControls } from "@/components/settings/panels/add-provider-profile-dialog";
import { DuplicateAccountNotice } from "@/components/settings/panels/add-provider-profile-dialog";
import {
  classifyProfileAwaitResult,
  type ProviderTargetLoginResult,
} from "@/components/settings/panels/use-provider-profile-login-flow";
import type { ProfilePinResolution } from "@/components/providers/provider-profile-model";
import {
  resolveTeamProfile,
  useTeamProviderRecords,
  type TeamProviderRecords,
  type TeamProviderRecordsAnswer,
  type TeamProviderRecordsRead,
} from "./team-provider-records";

interface TeamLoginResultOptions {
  readonly switchSourceProfileId: string | null;
  readonly controls: ProviderTargetLoginControls | null;
  readonly providerId: ProviderId;
  readonly environmentId: string;
  readonly teamName: string;
  readonly entryProfile: ProviderProfile | null;
  readonly onClose: () => void;
  readonly onSelect: (profileId: string) => void;
  readonly onCompletedUnlisted: (
    profileId: string,
    color: ProviderProfileAccentColor | undefined,
  ) => void;
  readonly onAddAsNew: () => void;
}

export function TeamProfileLoginResult(
  props: TeamLoginResultOptions & {
    readonly result: ProviderTargetLoginResult;
  },
): ReactNode {
  const result = props.result;
  if (result.kind === "target-refused")
    return (
      <ResultFooter
        message={teamSignInRefusalText(result.targetRefusal, props.teamName)}
        onDone={props.onClose}
        action={null}
      />
    );
  if (result.signInRecordingEnded !== null)
    return (
      <ResultFooter
        message={teamRecordingEndedText(
          result.signInRecordingEnded,
          props.teamName,
        )}
        onDone={props.onClose}
        action={null}
      />
    );
  const outcome = result.profileOutcome;
  switch (outcome?.kind) {
    case "target-refused":
      return (
        <ResultFooter
          message={teamSignInRefusalText(outcome.reason, props.teamName)}
          onDone={props.onClose}
          action={null}
        />
      );
    case "signed-in":
    case "already-signed-in":
      return (
        <TeamNamedLoginResult
          {...props}
          profileId={outcome.profileId}
          already={outcome.kind === "already-signed-in"}
          legacy={false}
        />
      );
    case "account-mismatch":
    case "account-unproven":
      if (props.entryProfile === null) break;
      return (
        <ResultFooter
          message={
            outcome.kind === "account-mismatch" ? (
              differentAccountText(props.entryProfile.label)
            ) : (
              <>
                {SIGN_IN_UNPROVEN_TEXT}
                <br />
                {profileNotChangedText(props.entryProfile.label)}
              </>
            )
          }
          onDone={props.onClose}
          action={
            <Button type="button" size="sm" onClick={props.onAddAsNew}>
              Switch account
            </Button>
          }
        />
      );
    default:
      if (outcome === null)
        return <TeamLegacyLoginResult {...props} result={result} />;
  }
  return (
    <ResultFooter
      message="Sign-in did not finish. Retry when you are ready."
      onDone={props.onClose}
      action={null}
    />
  );
}

function TeamLegacyLoginResult(
  props: TeamLoginResultOptions & {
    readonly result: Extract<
      ProviderTargetLoginResult,
      { readonly kind: "target-outcome" }
    >;
  },
): ReactNode {
  const legacy = classifyProfileAwaitResult(
    props.result,
    props.result.admissionId,
  );
  if (legacy.kind === "refused")
    return (
      <ResultFooter
        message={
          <ProviderLoginRefusalMessage
            providerId={props.providerId}
            refusal={legacy.refusal}
          />
        }
        onDone={props.onClose}
        action={
          <>
            <ProviderLoginRefusalAction refusal={legacy.refusal} />
            {props.controls === null ? null : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={props.controls.onSignInWithAnother}
              >
                {providerLoginRetryLabel(
                  legacy.refusal,
                  "Sign in with another",
                )}
              </Button>
            )}
          </>
        }
      />
    );
  // A rejected code authenticated nothing: a signed-in row is the account from before.
  if (
    legacy.kind === "authenticated" &&
    legacy.payload !== null &&
    !props.result.codeRejected
  )
    return (
      <TeamNamedLoginResult
        {...props}
        profileId={legacy.payload.profile.profileId}
        already={
          props.entryProfile === null &&
          legacy.payload.existingProfileId !== null
        }
        legacy
      />
    );
  return (
    <ResultFooter
      message="Sign-in did not finish. Retry when you are ready."
      onDone={props.onClose}
      action={null}
    />
  );
}

function ResultFooter(props: {
  readonly message: ReactNode;
  readonly onDone: () => void;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <DialogFooter>
      <div className="flex w-full flex-wrap items-center justify-end gap-2">
        <div role="status" className="min-w-0 flex-1 text-ui-sm">
          {props.message}
        </div>
        {props.action}
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={props.onDone}
        >
          Done
        </Button>
      </div>
    </DialogFooter>
  );
}

function TeamNamedLoginResult(props: {
  readonly profileId: string;
  readonly already: boolean;
  readonly legacy: boolean;
  readonly switchSourceProfileId: string | null;
  readonly controls: ProviderTargetLoginControls | null;
  readonly providerId: ProviderId;
  readonly environmentId: string;
  readonly onClose: () => void;
  readonly onSelect: (profileId: string) => void;
  readonly onCompletedUnlisted: (
    profileId: string,
    color: ProviderProfileAccentColor | undefined,
  ) => void;
}): ReactNode {
  const records = useTeamProviderRecords();
  const colorWrite = useTeamProfileColor(() => {});
  const mounted = useRef(true);
  const autoCommitted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const providerId = props.providerId;
  const answered = useAnsweredTeamProfile(records, providerId, props.profileId);
  const target = answered.target;
  const profile = target?.kind === "row" ? target.profile : null;
  const profileId = profile?.profileId ?? props.profileId;
  useUnlistedTeamSignIn({
    unlisted:
      target !== null && target.kind !== "row" && target.kind !== "removed",
    already: props.already,
    controls: props.controls,
    profileId,
    onCompletedUnlisted: props.onCompletedUnlisted,
    onSelect: props.onSelect,
    onClose: props.onClose,
  });
  // Resolved against the roster entry as it stands now, not this render: a
  // save's await can return after a newer read has recorded the removal.
  const selectLive = (): boolean => {
    if (!mounted.current) return false;
    const live = resolveTeamProfile(
      records?.current() ?? null,
      providerId,
      props.profileId,
    );
    if (live.kind !== "row") return false;
    props.onSelect(live.profile.profileId);
    return true;
  };
  // Use, and a sign-in whose color is settled, close on a live row only; a
  // removed account stays on "Was removed" until Done.
  const confirmLive = (): void => {
    if (selectLive()) props.onClose();
  };
  const finish = (): void => {
    if (!mounted.current) return;
    selectLive();
    props.onClose();
  };
  const saveColor = async (): Promise<void> => {
    if (profile === null || saving) return;
    const color = props.controls?.accentColor;
    if (props.already || color === undefined || profile.accentColor === color) {
      confirmLive();
      return;
    }
    setSaving(true);
    setSaveFailed(false);
    const saved = await colorWrite.save(
      props.environmentId,
      providerId,
      profileId,
      color,
    );
    if (!mounted.current) return;
    setSaving(false);
    if (!saved) {
      setSaveFailed(true);
      return;
    }
    confirmLive();
  };
  useEffect(() => {
    if (profile === null || props.already || autoCommitted.current) return;
    autoCommitted.current = true;
    void saveColor();
  });
  if (target === null && !answered.failed) return <MutedAgentSpinner />;
  if (target?.kind === "removed")
    return (
      <ResultFooter
        message={REMOVED_PROFILE_PIN_TEXT}
        onDone={props.onClose}
        action={null}
      />
    );
  if (profile === null)
    return (
      <MissingTeamLoginProfile
        readFailed={target === null}
        liveReadFailed={records?.readFailed}
        already={props.already}
        switchSourceProfileId={props.switchSourceProfileId}
        onClose={props.onClose}
        onRetry={answered.retry}
      />
    );
  if (saveFailed)
    return (
      <DialogFooter>
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <p role="status" className="min-w-0 flex-1 text-ui-sm">
            The account was signed in, but the profile color could not be saved.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={() => void saveColor()}>
            Retry
          </Button>
        </div>
      </DialogFooter>
    );
  return (
    <TeamNamedSuccessFooter
      profile={profile}
      already={props.already}
      legacy={props.legacy}
      sameSource={sameTeamAccount(
        answered.newest,
        providerId,
        props.switchSourceProfileId,
        profileId,
      )}
      controls={props.controls}
      onDone={finish}
      onUse={confirmLive}
      saving={saving}
    />
  );
}

function MissingTeamLoginProfile(props: {
  readonly readFailed: boolean;
  readonly liveReadFailed: boolean | undefined;
  readonly already: boolean;
  readonly switchSourceProfileId: string | null;
  readonly onClose: () => void;
  readonly onRetry: () => void;
}): ReactNode {
  const isExistingAccountSwitch =
    props.already && props.switchSourceProfileId !== null;
  if (props.readFailed || (isExistingAccountSwitch && props.liveReadFailed))
    return (
      <ResultFooter
        message={PROVIDER_STATE_UNREADABLE_COPY}
        onDone={props.onClose}
        action={
          <Button type="button" size="sm" onClick={props.onRetry}>
            Retry
          </Button>
        }
      />
    );
  if (props.already && !isExistingAccountSwitch)
    return (
      <ResultFooter
        message="Sign-in did not finish. Retry when you are ready."
        onDone={props.onClose}
        action={null}
      />
    );
  // A switch to an existing account waits for its row to show the Use confirmation.
  return <MutedAgentSpinner />;
}

/** A confirmed sign-in can close before its row arrives. The picked color is saved when the row appears. */
function useUnlistedTeamSignIn(args: {
  readonly unlisted: boolean;
  readonly already: boolean;
  readonly controls: ProviderTargetLoginControls | null;
  readonly profileId: string;
  readonly onCompletedUnlisted: TeamLoginResultOptions["onCompletedUnlisted"];
  readonly onSelect: (profileId: string) => void;
  readonly onClose: () => void;
}): void {
  const completed = useRef(false);
  useEffect(() => {
    if (!args.unlisted || args.already || completed.current) return;
    completed.current = true;
    args.onCompletedUnlisted(args.profileId, args.controls?.accentColor);
    args.onSelect(args.profileId);
    args.onClose();
  });
}

function TeamNamedSuccessFooter(props: {
  readonly profile: ProviderProfile;
  readonly already: boolean;
  readonly legacy: boolean;
  readonly sameSource: boolean;
  readonly controls: ProviderTargetLoginControls | null;
  readonly onDone: () => void;
  readonly onUse: () => void;
  readonly saving: boolean;
}): ReactNode {
  if (props.already && props.sameSource)
    return (
      <ResultFooter
        message={alreadySignedInAsText(props.profile.label)}
        onDone={props.onDone}
        action={null}
      />
    );
  if (props.already && props.legacy)
    return (
      <>
        <DuplicateAccountNotice profile={props.profile} />
        <ResultFooter
          message={null}
          onDone={props.onDone}
          action={
            props.controls === null ? null : (
              <Button
                type="button"
                size="sm"
                onClick={props.controls.onSignInWithAnother}
              >
                Sign in again
              </Button>
            )
          }
        />
      </>
    );
  if (props.already)
    return (
      <DialogFooter>
        <div className="flex w-full flex-wrap items-center justify-end gap-2">
          <p role="status" className="min-w-0 flex-1 text-ui-sm">
            {alreadySignedInAsText(props.profile.label)}
          </p>
          {props.controls === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={props.controls.onSignInWithAnother}
            >
              Sign in with another
            </Button>
          )}
          <Button type="button" size="sm" onClick={props.onUse}>
            Use
          </Button>
        </div>
      </DialogFooter>
    );
  return (
    <DialogFooter>
      <p role="status" className="text-ui-sm">
        {signedInAsText(props.profile.label)}
      </p>
      {props.saving ? <MutedAgentSpinner /> : null}
    </DialogFooter>
  );
}

function teamRecordingEndedText(
  reason: SignInRecordingEnd,
  teamName: string,
): string {
  if (reason === "forbidden")
    return teamSignInRefusalText("not-authorized", teamName);
  if (reason === "unavailable")
    return teamSignInRefusalText("target-unavailable", teamName);
  return "Sign-in did not finish. Retry when you are ready.";
}

/**
 * A named answer waits for the roster entry to answer a read asked after it,
 * then follows that entry's newest successful read: `target` is the answered id
 * as that read resolves it, null until one has. `failed`: only failures have
 * answered since.
 */
function useAnsweredTeamProfile(
  records: TeamProviderRecords | null,
  providerId: ProviderId,
  profileId: string,
): {
  readonly newest: TeamProviderRecordsRead | null;
  readonly target: ProfilePinResolution | null;
  readonly failed: boolean;
  readonly retry: () => void;
} {
  const [answer, setAnswer] = useState<{
    readonly entryHash: string;
    readonly answer: TeamProviderRecordsAnswer;
  } | null>(null);
  const [asks, setAsks] = useState(0);
  const ask = records?.ask;
  const entryHash = records?.entryHash;
  useEffect(() => {
    if (ask === undefined || entryHash === undefined) return;
    return ask((next) =>
      setAnswer((prior) =>
        prior?.entryHash === entryHash && prior.answer === "answered"
          ? prior
          : { entryHash, answer: next },
      ),
    );
  }, [ask, entryHash, asks]);
  // An answer is evidence about the entry it landed in. It is checked in the
  // render that judges that entry's rows, because the rows move to a new entry
  // in the same render as the key.
  const held =
    records !== null && answer?.entryHash === records.entryHash
      ? answer.answer
      : null;
  const newest = held === "answered" ? records : null;
  return {
    newest,
    target:
      newest === null
        ? null
        : resolveTeamProfile(newest, providerId, profileId),
    failed: records === null || held === "failed",
    retry: () => setAsks((count) => count + 1),
  };
}

/** Whether a switch landed on the account it started from, through any id it was folded into. */
function sameTeamAccount(
  read: TeamProviderRecordsRead | null,
  providerId: ProviderId,
  sourceProfileId: string | null,
  profileId: string,
): boolean {
  if (read === null || sourceProfileId === null) return false;
  const source = resolveTeamProfile(read, providerId, sourceProfileId);
  return source.kind === "row" && source.profile.profileId === profileId;
}

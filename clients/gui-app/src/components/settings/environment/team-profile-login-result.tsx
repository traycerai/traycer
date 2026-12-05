import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { profileDisplayLabel } from "@/components/providers/provider-profile-model";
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
  SIGN_IN_UNPROVEN_TEXT,
} from "@/components/providers/profile-sync-copy";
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
import {
  useTeamProviderRecords,
  type TeamProviderRecords,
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
          restored={
            outcome.kind === "signed-in" && outcome.restoredExisting === true
          }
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
  if (legacy.kind === "authenticated" && legacy.payload !== null)
    return (
      <TeamNamedLoginResult
        {...props}
        profileId={legacy.payload.profile.profileId}
        already={
          props.entryProfile === null &&
          legacy.payload.existingProfileId !== null
        }
        restored={false}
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

interface NamedProfileRead {
  readonly profile: ProviderProfile | null;
  readonly failed: boolean;
}

function TeamNamedLoginResult(props: {
  readonly profileId: string;
  readonly already: boolean;
  readonly restored: boolean;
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
  const [read, setRead] = useState<NamedProfileRead | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const initialRead = useRef<Promise<NamedProfileRead> | null>(null);
  const reread = records?.reread;
  const providerId = props.providerId;
  const profileId = props.profileId;
  useEffect(() => {
    if (initialRead.current === null)
      initialRead.current = readNamedTeamProfile(reread, providerId, profileId);
    let active = true;
    void initialRead.current.then((answer) => {
      if (active) setRead(answer);
    });
    return () => {
      active = false;
    };
  }, [reread, providerId, profileId]);
  const liveProfile = findTeamLoginProfile(
    records?.providers,
    providerId,
    profileId,
  );
  const profile = liveProfile ?? read?.profile ?? null;
  useUnlistedTeamSignIn({
    read,
    profile,
    already: props.already,
    restored: props.restored,
    controls: props.controls,
    profileId,
    onCompletedUnlisted: props.onCompletedUnlisted,
    onSelect: props.onSelect,
    onClose: props.onClose,
  });
  const done = (): void => {
    if (mounted.current && profile !== null) {
      if (props.restored)
        toast.success(`Signed in to ${profileDisplayLabel(profile)}`);
      props.onSelect(profileId);
      props.onClose();
    }
  };
  const saveColor = async (): Promise<void> => {
    if (profile === null || saving) return;
    const color = props.controls?.accentColor;
    if (
      props.already ||
      props.restored ||
      color === undefined ||
      profile.accentColor === color
    ) {
      done();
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
    done();
  };
  useEffect(() => {
    if (profile === null || props.already || autoCommitted.current) return;
    autoCommitted.current = true;
    void saveColor();
  });
  if (read === null) return <MutedAgentSpinner />;
  if (profile === null)
    return (
      <MissingTeamLoginProfile
        readFailed={read.failed}
        liveReadFailed={records?.readFailed}
        already={props.already}
        switchSourceProfileId={props.switchSourceProfileId}
        onClose={props.onClose}
        onRetry={() => {
          void readNamedTeamProfile(reread, providerId, profileId).then(
            setRead,
          );
        }}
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
      sameSource={props.switchSourceProfileId === profileId}
      controls={props.controls}
      onDone={done}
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
  // A switch to an existing account waits for its row to show the Use confirmation; a restored profile waits for its row to select it.
  return <MutedAgentSpinner />;
}

/** A new confirmed sign-in can close before its row arrives; the picked color is saved when the row appears. A restored profile keeps its color and waits for its row. */
function useUnlistedTeamSignIn(args: {
  readonly read: NamedProfileRead | null;
  readonly profile: ProviderProfile | null;
  readonly already: boolean;
  readonly restored: boolean;
  readonly controls: ProviderTargetLoginControls | null;
  readonly profileId: string;
  readonly onCompletedUnlisted: TeamLoginResultOptions["onCompletedUnlisted"];
  readonly onSelect: (profileId: string) => void;
  readonly onClose: () => void;
}): void {
  const unlisted =
    args.read !== null && !args.read.failed && args.profile === null;
  const completed = useRef(false);
  useEffect(() => {
    if (!unlisted || args.already || args.restored || completed.current) return;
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
          <Button type="button" size="sm" onClick={props.onDone}>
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

async function readNamedTeamProfile(
  reread: TeamProviderRecords["reread"] | undefined,
  providerId: ProviderId,
  profileId: string,
): Promise<NamedProfileRead> {
  const providers = (await reread?.()) ?? null;
  return {
    profile: findTeamLoginProfile(
      providers ?? undefined,
      providerId,
      profileId,
    ),
    failed: providers === null,
  };
}

function findTeamLoginProfile(
  providers: TeamProviderRecords["providers"] | undefined,
  providerId: string,
  profileId: string,
): ProviderProfile | null {
  return (
    providers
      ?.find((provider) => provider.providerId === providerId)
      ?.profiles.find((profile) => profile.profileId === profileId) ?? null
  );
}

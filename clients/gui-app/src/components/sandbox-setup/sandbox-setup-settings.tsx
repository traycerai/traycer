import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SandboxSetupApproval } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useFixSandboxSetup } from "@/hooks/sandbox-setup/use-fix-sandbox-setup";
import { useSandboxSetupVersionAction } from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import {
  isSandboxSetupOn,
  useSandboxSetupIdentity,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { SandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import type {
  SandboxSetupSettings,
  SandboxSetupOs,
  SandboxSetupTarget,
} from "./sandbox-setup-account";
import {
  SandboxSetupBuilds,
  type UseSetupBuildInput,
} from "./sandbox-setup-builds";
import {
  SandboxSetupError,
  SandboxSetupReadFailed,
} from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import type { PlatformSetupSettings } from "./sandbox-setup-platforms";
import { SandboxSetupProposalCard } from "./sandbox-setup-proposal-card";
import { SandboxSetupRepositories } from "./sandbox-setup-repositories";
import { SandboxSetupRows } from "./sandbox-setup-rows";
import { SandboxSetupScriptBox } from "./sandbox-setup-script-box";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

interface SetupSettingsProps {
  readonly environmentId: string;
  readonly setup: SandboxSetupTab;
  readonly onNewTask: Readonly<Record<SandboxSetupOs, (() => void) | null>>;
  readonly beforeFixOpen: (() => void) | null;
}

type SettingsReviewEntry = SandboxSetupSettings["waiting"][number];

export function SandboxSetupSettingsSection(props: SetupSettingsProps) {
  if (props.setup.platforms.length === 0)
    return <SetupReadError setup={props.setup} />;
  return <SetupSettingsBody {...props} />;
}

function SetupSettingsBody(props: SetupSettingsProps) {
  const { environmentId, setup } = props;
  const { platforms } = setup;
  const [review, setReview] = useState<
    (SetupSelection & { readonly entry: SettingsReviewEntry }) | null
  >(null);
  const { rebuild, useBuild } = useSandboxSetupBuildActions(environmentId);
  // The open log and the fix are held here, not in a row: the row they were
  // pressed in can change or go. The log stays open, and the fix's task still
  // opens once its log is ready.
  const [openLogBuildId, setOpenLogBuildId] = useState<string | null>(null);
  const fix = useFixSandboxSetup({
    environmentId,
    beforeFixOpen: props.beforeFixOpen,
  });
  const now = useNowMs(30_000, true);
  const reviewedPlatform = editableSetup(platforms, review);
  if (review !== null && reviewedPlatform === undefined) setReview(null);
  return (
    <section
      aria-label="Setup"
      className="@container/setup mb-6 flex min-w-0 flex-col gap-6"
    >
      <SetupIntro
        canEdit={platforms.some(({ settings }) => settings.canEdit)}
      />
      <SetupReadError setup={setup} />
      <SettingsWaiting platforms={platforms} onReview={setReview} />
      <SandboxSetupScriptBox
        setup={setup}
        now={now}
        rebuild={{
          start: ({ target, settings }) => {
            if (settings.approved === null) return;
            rebuild.mutate({
              os: target.os,
              approvalNumber: settings.approved.approvalNumber,
              turnOnCount: settings.setup.turnOnCount,
            });
          },
          pendingOs: rebuild.isPending ? rebuild.variables.os : null,
          failed: rebuild.isError,
        }}
        onNewTask={props.onNewTask}
      />
      <SandboxSetupRepositories
        environmentId={environmentId}
        setup={setup}
        fix={fix}
        onOpenLog={setOpenLogBuildId}
      />
      <SandboxSetupBuilds
        platforms={platforms}
        now={now}
        useBuild={{
          start: useBuild.mutate,
          pendingBuildId: useBuild.isPending
            ? useBuild.variables.buildId
            : null,
          failed: useBuild.isError,
        }}
        fix={fix}
        onOpenLog={setOpenLogBuildId}
      />
      {openLogBuildId === null ? null : (
        <SandboxSetupLogDialog
          environmentId={environmentId}
          buildId={openLogBuildId}
          onClose={() => setOpenLogBuildId(null)}
        />
      )}
      {review === null || reviewedPlatform === undefined ? null : (
        <SettingsReview
          target={reviewedPlatform.target}
          settings={reviewedPlatform.settings}
          entry={review.entry}
          onClose={() => setReview(null)}
        />
      )}
    </section>
  );
}

function SetupReadError(props: { readonly setup: SandboxSetupTab }) {
  const { failedReads } = props.setup;
  return failedReads === null ? null : (
    <SandboxSetupReadFailed
      retrying={failedReads.retrying}
      onRetry={failedReads.retry}
    />
  );
}

function SetupIntro(props: { readonly canEdit: boolean }) {
  return (
    <p className="text-ui-sm text-muted-foreground">
      New sandboxes start from an image, built by running your setup script.
      {props.canEdit ? null : (
        <>
          {" "}
          Only editors can change it.{" "}
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={() => navigateToSettingsSection("members")}
          >
            Members
          </Button>
        </>
      )}
    </p>
  );
}

interface SetupSelection {
  readonly os: SandboxSetupOs;
  readonly turnOnCount: number;
}

/**
 * An open review belongs to the setup it opened on, and holds only while the
 * held answer still lets the viewer edit that setup. An answer of off, of no
 * edit or of a new turn-on ends it for good, so a later editable answer does
 * not open it again unasked. A failed check keeps the last answer in
 * `platforms`, so it stays through it.
 */
function editableSetup(
  platforms: readonly PlatformSetupSettings[],
  selection: SetupSelection | null,
): PlatformSetupSettings | undefined {
  if (selection === null) return undefined;
  return platforms.find(
    ({ target, settings }) =>
      target.os === selection.os &&
      settings.canEdit &&
      settings.setup.turnOnCount === selection.turnOnCount,
  );
}

function useSandboxSetupBuildActions(environmentId: string) {
  const { auth, userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const capturePress = () => {
    if (auth === null) throw new Error("Sign in to rebuild setup.");
    return { auth, cloud: auth.environmentCloud() };
  };
  const invalidate = async (): Promise<void> => {
    await queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  };
  const rebuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "rebuild"),
    mutationFn: async (approval: SandboxSetupApproval, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.rebuildSandboxSetup(
        environmentId,
        approval,
      );
      // What is shown is the reads' to decide: a write's answer, a missing
      // route included, is only a failed save.
      if (result.kind !== "ok") throw new Error("Could not rebuild setup.");
    },
    onSuccess: invalidate,
  });
  const useBuild = usePressCapturedMutation(capturePress, {
    mutationKey: sandboxSetupQueryKeys.action(environmentId, "use-build"),
    mutationFn: async (input: UseSetupBuildInput, pressed) => {
      if (!pressed.cloud.onOriginSignIn()) return;
      const result = await pressed.auth.selectSandboxSetupBuild(
        environmentId,
        input.buildId,
        input.turnOnCount,
      );
      if (result.kind !== "ok") throw new Error("Could not use this setup.");
    },
    onSuccess: invalidate,
  });
  return { rebuild, useBuild };
}

function SettingsWaiting(props: {
  readonly platforms: readonly PlatformSetupSettings[];
  readonly onReview: (
    review: SetupSelection & { readonly entry: SettingsReviewEntry },
  ) => void;
}) {
  const rows = props.platforms.flatMap(({ target, settings }) =>
    settings.canEdit
      ? settings.waiting.map((entry) => ({
          entry,
          target,
          turnOnCount: settings.setup.turnOnCount,
        }))
      : [],
  );
  if (rows.length === 0) return null;
  return (
    <SandboxSetupRows title="Waiting for you" columns={null}>
      {rows.map(({ entry, target, turnOnCount }) => (
        <SettingsWaitingRow
          key={entry.versionId}
          entry={entry}
          environmentId={target.environmentId}
          turnOnCount={turnOnCount}
          onReview={() => props.onReview({ entry, os: target.os, turnOnCount })}
        />
      ))}
    </SandboxSetupRows>
  );
}

/**
 * Somebody else's setup is ended by declining it, in its review, so the sender
 * reads why. Its row keeps Discard only for an account service that has no
 * Decline, which its version read tells by leaving out when it was sent.
 */
function useRowDiscards(
  environmentId: string,
  entry: SettingsReviewEntry,
): boolean {
  const { userId } = useSandboxSetupIdentity();
  const own = entry.author !== null && entry.author.userId === userId;
  const read = useSandboxSetupVersion(
    environmentId,
    own ? null : entry.versionId,
  ).data;
  return own || (isSandboxSetupOn(read) && read?.version.sentAt === undefined);
}

function SettingsWaitingRow(props: {
  readonly entry: SettingsReviewEntry;
  readonly environmentId: string;
  readonly turnOnCount: number;
  readonly onReview: () => void;
}) {
  const { entry, environmentId, turnOnCount } = props;
  const action = useSandboxSetupVersionAction(
    environmentId,
    entry.versionId,
    turnOnCount,
  );
  const refusal = action.data?.kind === "refused" ? action.data.code : null;
  const locked = action.isPending || action.data !== undefined;
  const authorName = entry.author?.displayName ?? null;
  const discards = useRowDiscards(environmentId, entry);
  return (
    <li className="flex min-h-12 flex-wrap items-center gap-2 py-2 ps-4 pe-2.5">
      <span className="me-auto">
        Add{" "}
        {entry.repositories
          .map(({ owner, repo }) => `${owner}/${repo}`)
          .join(", ")}
        {authorName === null ? null : ` · proposed by ${authorName}`}
      </span>
      {refusal === null ? null : (
        <SandboxSetupVersionBadge
          pill={refusal === "setup_waiting" ? "waiting" : "changed"}
        />
      )}
      <Button
        type="button"
        size="sm"
        disabled={locked}
        onClick={props.onReview}
      >
        Review
      </Button>
      {discards ? (
        <>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={locked}
            aria-busy={action.pendingAction === "discard"}
            onClick={() =>
              action.mutate({
                action: "discard",
                versionId: entry.versionId,
                turnOnCount,
                expectedState: "sent",
              })
            }
          >
            Discard
            {action.pendingAction === "discard" ? (
              <SandboxSetupWorking />
            ) : null}
          </Button>
          {action.isError && action.lastAction === "discard" ? (
            <SandboxSetupError operation="save" />
          ) : null}
        </>
      ) : null}
    </li>
  );
}

function SettingsReview(props: {
  readonly target: SandboxSetupTarget;
  readonly settings: SandboxSetupSettings;
  readonly entry: SettingsReviewEntry;
  readonly onClose: () => void;
}) {
  const { environmentId } = props.target;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent aria-describedby={undefined} className="flex flex-col">
        <DialogHeader>
          <DialogTitle>Review</DialogTitle>
        </DialogHeader>
        {/* The card pins to its scroller, inside the dialog's padding. */}
        <div className="min-h-0 overflow-y-auto">
          <SandboxSetupProposalCard
            environmentId={environmentId}
            versionId={props.entry.versionId}
            repositories={props.entry.repositories}
            source={{
              kind: "review",
              settings: props.settings,
              onDecided: props.onClose,
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

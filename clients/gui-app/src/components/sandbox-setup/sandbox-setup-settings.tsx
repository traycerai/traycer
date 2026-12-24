import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useEffect, useState } from "react";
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
  useSandboxSetupIdentity,
  useSandboxSetupSettings,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { SandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import {
  isSandboxSetupReviewAnchor,
  sandboxSetupReviewAnchor,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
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
type SettingsReviewSelection = SetupSelection & {
  readonly entry: SettingsReviewEntry;
};

/** A version whose review Settings was opened for, until it is found or gone. */
interface ReviewRequest {
  readonly anchor: string;
  readonly requestedAt: number;
}

export function SandboxSetupSettingsSection(props: SetupSettingsProps) {
  const reviewRequest = useReviewRequest();
  return (
    <>
      {reviewRequest === null ? null : (
        <SettingsReviewRequest
          environmentId={props.environmentId}
          request={reviewRequest}
        />
      )}
      {props.setup.platforms.length === 0 ? (
        <SetupReadError setup={props.setup} />
      ) : (
        <SetupSettingsBody {...props} reviewRequest={reviewRequest} />
      )}
    </>
  );
}

/** The pending reveal, when what it asks for is a version's review. */
function useReviewRequest(): ReviewRequest | null {
  const reveal = useSettingsSearchStore((state) => state.pendingReveal);
  if (reveal === null || reveal.anchor === null) return null;
  return isSandboxSetupReviewAnchor(reveal.anchor)
    ? { anchor: reveal.anchor, requestedAt: reveal.requestedAt }
    : null;
}

/**
 * Reads the setup again for a review request, since a held answer can be older
 * than the send. An answer without the version ends the request: it no longer
 * waits for this person, and they stay on its setup. With no answer the
 * reveal's own deadline ends it.
 */
function SettingsReviewRequest(props: {
  readonly environmentId: string;
  readonly request: ReviewRequest;
}) {
  const { environmentId } = props;
  const { anchor, requestedAt } = props.request;
  const { userId } = useSandboxSetupIdentity();
  const queryClient = useQueryClient();
  const linux = useSandboxSetupSettings({ environmentId, os: "linux" });
  const windows = useSandboxSetupSettings({ environmentId, os: "windows" });
  useEffect(() => {
    void queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  }, [environmentId, queryClient, requestedAt, userId]);
  const gone = [linux, windows].every(
    ({ data, dataUpdatedAt }) =>
      data !== undefined &&
      dataUpdatedAt >= requestedAt &&
      !(
        data !== null &&
        data.canEdit &&
        data.waiting.some(
          ({ versionId }) => sandboxSetupReviewAnchor(versionId) === anchor,
        )
      ),
  );
  useEffect(() => {
    if (gone) useSettingsSearchStore.getState().clearReveal();
  }, [gone]);
  return null;
}

function SetupSettingsBody(
  props: SetupSettingsProps & { readonly reviewRequest: ReviewRequest | null },
) {
  const { environmentId, setup, reviewRequest } = props;
  const { platforms } = setup;
  const [review, setReview] = useState<SettingsReviewSelection | null>(null);
  const [openedRequestAt, setOpenedRequestAt] = useState<number | null>(null);
  const waiting = waitingReviews(platforms);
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
  // Once per request, during render, so a review the person closes stays closed.
  if (reviewRequest !== null && reviewRequest.requestedAt !== openedRequestAt) {
    const requested = waiting.find(
      ({ entry }) =>
        sandboxSetupReviewAnchor(entry.versionId) === reviewRequest.anchor,
    );
    if (requested !== undefined) {
      setOpenedRequestAt(reviewRequest.requestedAt);
      setReview(requested);
    }
  }
  return (
    <section
      aria-label="Setup"
      className="@container/setup mb-6 flex min-w-0 flex-col gap-6"
    >
      <SetupIntro
        canEdit={platforms.some(({ settings }) => settings.canEdit)}
      />
      <SetupReadError setup={setup} />
      <SettingsWaiting
        environmentId={environmentId}
        waiting={waiting}
        onReview={setReview}
      />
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

/** The versions waiting for the viewer to save them, on every platform. */
function waitingReviews(
  platforms: readonly PlatformSetupSettings[],
): readonly SettingsReviewSelection[] {
  return platforms.flatMap(({ target, settings }) =>
    settings.canEdit
      ? settings.waiting.map((entry) => ({
          entry,
          os: target.os,
          turnOnCount: settings.setup.turnOnCount,
        }))
      : [],
  );
}

function SettingsWaiting(props: {
  readonly environmentId: string;
  readonly waiting: readonly SettingsReviewSelection[];
  readonly onReview: (review: SettingsReviewSelection) => void;
}) {
  if (props.waiting.length === 0) return null;
  return (
    <SandboxSetupRows title="Waiting for you" columns={null}>
      {props.waiting.map((review) => (
        <SettingsWaitingRow
          key={review.entry.versionId}
          entry={review.entry}
          environmentId={props.environmentId}
          turnOnCount={review.turnOnCount}
          onReview={() => props.onReview(review)}
        />
      ))}
    </SandboxSetupRows>
  );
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
  return (
    <li
      className="flex min-h-12 flex-wrap items-center gap-2 py-2 ps-4 pe-2.5"
      data-settings-anchor={sandboxSetupReviewAnchor(entry.versionId)}
    >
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
        {action.pendingAction === "discard" ? <SandboxSetupWorking /> : null}
      </Button>
      {action.isError ? <SandboxSetupError operation="save" /> : null}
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

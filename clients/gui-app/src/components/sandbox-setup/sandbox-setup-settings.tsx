import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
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
import { useSandboxSetupBuildActions } from "@/hooks/sandbox-setup/use-sandbox-setup-build-actions";
import {
  isSandboxSetupOn,
  useSandboxSetupIdentity,
  useSandboxSetupSettings,
  useSandboxSetupVersion,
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
  SandboxSetupError,
  SandboxSetupReadFailed,
} from "./sandbox-setup-cards";
import { SandboxSetupLogDialog } from "./sandbox-setup-log-dialog";
import type { PlatformSetupSettings } from "./sandbox-setup-platforms";
import { SandboxSetupProposalCard } from "./sandbox-setup-proposal-card";
import { SandboxSetupRepositories } from "./sandbox-setup-repositories";
import { SandboxSetupRows } from "./sandbox-setup-rows";
import {
  SandboxSetupScriptBox,
  type MacSetupTask,
} from "./sandbox-setup-script-box";
import {
  SandboxSetupVersionBadge,
  SandboxSetupWorking,
} from "./sandbox-setup-version-card";

interface SetupSettingsProps {
  readonly macTask?: MacSetupTask | null;
  readonly environmentId: string;
  readonly setup: SandboxSetupTab;
  readonly onNewTask: Readonly<
    Record<Exclude<SandboxSetupOs, "macos">, (() => void) | null>
  >;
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
        <UnansweredSetup setup={props.setup} />
      ) : (
        <SetupSettingsBody {...props} reviewRequest={reviewRequest} />
      )}
    </>
  );
}

function UnansweredSetup({ setup }: { readonly setup: SandboxSetupTab }) {
  const { reads } = setup;
  if (!reads.macLoading && !reads.failedSystems.includes("macos")) return null;
  return (
    <div className="flex min-h-56 items-center justify-center p-6">
      {reads.macLoading ? (
        <SandboxSetupWorking />
      ) : (
        <SandboxSetupReadFailed onRetry={reads.readAgain} />
      )}
    </div>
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
  const macos = useSandboxSetupSettings({ environmentId, os: "macos" });
  useEffect(() => {
    void queryClient.invalidateQueries({
      queryKey: sandboxSetupQueryKeys.environment(userId, environmentId),
    });
  }, [environmentId, queryClient, requestedAt, userId]);
  const gone = [linux, windows, macos].every(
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
    if (!gone) return;
    const { pendingReveal, clearReveal } = useSettingsSearchStore.getState();
    // Only this one: the person can have asked for something else since.
    if (pendingReveal?.requestedAt === requestedAt) clearReveal(pendingReveal);
  }, [gone, requestedAt]);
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
            if (settings.approved === null || target.os === "macos") return;
            rebuild.mutate({
              os: target.os,
              approvalNumber: settings.approved.approvalNumber,
              turnOnCount: settings.setup.turnOnCount,
            });
          },
          pendingOs: rebuild.isPending ? rebuild.variables.os : null,
          failed: rebuild.isError,
        }}
        useBuild={{
          start: (build, turnOnCount) =>
            setup.history.goBack(build, () =>
              useBuild.mutateAsync({ buildId: build.buildId, turnOnCount }),
            ),
          failed: useBuild.isError,
        }}
        fix={fix}
        onOpenLog={setOpenLogBuildId}
        macTask={props.macTask ?? null}
        onNewTask={props.onNewTask}
      />
      <SandboxSetupRepositories
        environmentId={environmentId}
        setup={setup}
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

function SetupIntro(props: { readonly canEdit: boolean }) {
  return (
    <p className="text-ui-sm text-muted-foreground">
      Linux and Windows sandboxes start from an image, built by running your
      setup script. A macOS sandbox runs its script when it is created.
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
    <SandboxSetupRows title="Waiting for you">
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
  const { lastSentAt } = action;
  // A press about an earlier Send of the version says nothing of this one. An
  // older account service does not say which Send a reviewed version is of.
  const applies = lastSentAt === undefined || lastSentAt === entry.sentAt;
  const outcome = applies ? action.data : undefined;
  const refusal = outcome?.kind === "refused" ? outcome.code : null;
  const locked = action.isPending || outcome !== undefined;
  const authorName = entry.author?.displayName ?? null;
  const discards = useRowDiscards(environmentId, entry);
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
                sentAt: entry.sentAt,
              })
            }
          >
            Discard
            {action.pendingAction === "discard" ? (
              <SandboxSetupWorking />
            ) : null}
          </Button>
          {applies && action.isError && action.lastAction === "discard" ? (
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

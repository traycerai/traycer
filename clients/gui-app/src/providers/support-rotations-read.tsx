import { useEffect, useRef, type ReactNode } from "react";
import {
  readSecretRotation,
  type ListedSecret,
} from "@traycer-clients/shared/environment/configuration-secrets";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useEnvironmentCloudOwnRead } from "@/hooks/environment/use-environment-cloud";
import { askSecretsList } from "@/lib/environment/secrets-list-asks";
import {
  bindReportIssueDraftEnvironmentId,
  getReportIssueDraftEnvironmentId,
  type ReportIssuePrivateDiagnostics,
} from "@/lib/report-issue-draft-context";
import {
  clearSupportBoundDraftEnvironment,
  setSupportBoundDraftEnvironment,
  setSupportReportedRotations,
  useSupportContextRegistry,
  type CapturedField,
  type SupportReportedEnvironment,
} from "@/lib/support-context-registry";
import {
  supportEnvironmentRotations,
  type SupportEnvironmentRotationRead,
  type SupportEnvironmentSection,
} from "@/lib/support-environment-section";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

/**
 * Reads the state of the reported computer's replaced secrets while a report
 * that carries its environment is open. The report takes what has arrived when
 * it is sent and never waits for the rest, which stops as it closes or if the
 * computer moves to another environment.
 */
export function SupportRotationsRead(): ReactNode {
  const draftId = useDesktopDialogStore((state) => state.reportIssueDraftId);
  const diagnostics = useDesktopDialogStore((state) =>
    state.activeDialog === "report-issue" &&
    state.reportIssueDraftContext !== null &&
    state.reportIssueDraftContext.privateDiagnostics.environment.status !==
      "unavailable"
      ? state.reportIssueDraftContext.privateDiagnostics
      : null,
  );
  if (
    diagnostics === null ||
    diagnostics.environment.status === "unavailable"
  ) {
    return null;
  }
  return (
    <ReportRotationsSession
      key={draftId}
      draftId={draftId}
      diagnostics={diagnostics}
      captured={diagnostics.environment.value}
    />
  );
}

function sameCapturedEnvironment(
  current: CapturedField<SupportEnvironmentSection>,
  captured: SupportEnvironmentSection,
): boolean {
  return (
    current.status !== "unavailable" &&
    current.value.hostId === captured.hostId &&
    current.value.principal === captured.principal &&
    current.value.bindingGeneration === captured.bindingGeneration
  );
}

function ReportRotationsSession(props: {
  readonly draftId: number;
  readonly diagnostics: ReportIssuePrivateDiagnostics;
  readonly captured: SupportEnvironmentSection;
}): ReactNode {
  const { draftId, diagnostics, captured } = props;
  const reported = useSupportContextRegistry(
    (state) => state.reportedEnvironment,
  );
  const currentEnvironment = useSupportContextRegistry(
    (state) => state.environment,
  );
  const boundForDraft = useSupportContextRegistry((state) =>
    state.boundDraftEnvironment?.draftId === draftId
      ? state.boundDraftEnvironment.environmentId
      : null,
  );
  const capturedAtOpen = getReportIssueDraftEnvironmentId(diagnostics);
  const targetEnvironmentId = capturedAtOpen ?? boundForDraft;

  useEffect(() => {
    if (
      targetEnvironmentId !== null ||
      reported === null ||
      reported.hostId !== captured.hostId ||
      !sameCapturedEnvironment(currentEnvironment, captured)
    ) {
      return;
    }
    bindReportIssueDraftEnvironmentId(diagnostics, reported.environmentId);
    setSupportBoundDraftEnvironment({
      draftId,
      environmentId: reported.environmentId,
    });
  }, [
    targetEnvironmentId,
    reported,
    captured,
    currentEnvironment,
    diagnostics,
    draftId,
  ]);

  useEffect(() => () => clearSupportBoundDraftEnvironment(draftId), [draftId]);

  if (
    targetEnvironmentId === null ||
    reported === null ||
    reported.hostId !== captured.hostId ||
    reported.environmentId !== targetEnvironmentId
  ) {
    return null;
  }
  return <OpenReportRotations draftId={draftId} reported={reported} />;
}

function OpenReportRotations(props: {
  readonly draftId: number;
  readonly reported: SupportReportedEnvironment;
}): null {
  const { reported } = props;
  const answers = useRef<RotationAnswers>(new Map());
  useEnvironmentCloudOwnRead({
    method: "environment.secrets.rotation",
    params: { environmentId: reported.environmentId },
    cacheKeyIdentity: ["support-report", props.draftId],
    read: (cloud, query) =>
      readRotations(cloud, reported, answers.current, query.signal),
    enabled: true,
  });
  useEffect(() => () => setSupportReportedRotations(null), []);
  return null;
}

const ROTATIONS_AT_ONCE = 4;

/** What an open report has been answered, by secret. */
type RotationAnswers = Map<string, SupportEnvironmentRotationRead["rotation"]>;

/**
 * Tells the report each answer as it comes, the last changed secrets first. A
 * secret read before keeps its answer until the new one replaces it.
 */
async function readRotations(
  cloud: EnvironmentCloud,
  reported: SupportReportedEnvironment,
  answers: RotationAnswers,
  signal: AbortSignal,
): Promise<true> {
  const { environmentId, hostId } = reported;
  const { secrets } = await askSecretsList(cloud, environmentId, signal);
  if (signal.aborted) return true;
  const newestFirst = secrets.toSorted((a, b) => b.updatedAt - a.updatedAt);
  const waiting = [...newestFirst];
  const tell = (): void =>
    setSupportReportedRotations({
      hostId,
      environmentId,
      rotations: supportEnvironmentRotations(
        newestFirst.map(({ secretId, name }) => ({
          secretName: name,
          rotation: answers.get(secretId) ?? null,
        })),
      ),
    });
  const readNext = async (): Promise<void> => {
    const secret: ListedSecret | undefined = waiting.shift();
    if (secret === undefined) return;
    // One that can't be read says what it last did, or is left out.
    const answer = await readSecretRotation(cloud, environmentId, {
      environmentId,
      secretId: secret.secretId,
    }).catch(() => null);
    if (signal.aborted) return;
    if (answer !== null) {
      answers.set(secret.secretId, answer.rotation);
      tell();
    }
    await readNext();
  };
  tell();
  await Promise.all(Array.from({ length: ROTATIONS_AT_ONCE }, readNext));
  return true;
}

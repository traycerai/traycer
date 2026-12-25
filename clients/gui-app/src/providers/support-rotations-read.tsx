import { useEffect, useRef, type ReactNode } from "react";
import {
  readSecretRotation,
  type ListedSecret,
} from "@traycer-clients/shared/environment/configuration-secrets";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { useEnvironmentCloudOwnRead } from "@/hooks/environment/use-environment-cloud";
import { askSecretsList } from "@/lib/environment/secrets-list-asks";
import {
  setSupportReportedRotations,
  useSupportContextRegistry,
  type SupportReportedEnvironment,
} from "@/lib/support-context-registry";
import {
  supportEnvironmentRotations,
  type SupportEnvironmentRotationRead,
} from "@/lib/support-environment-section";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";

/**
 * Reads the state of the reported computer's replaced secrets while a report
 * that carries its environment is open. The report takes what has arrived when
 * it is sent and never waits for the rest, which stops as it closes.
 */
export function SupportRotationsRead(): ReactNode {
  const draftId = useDesktopDialogStore((state) => state.reportIssueDraftId);
  const reportedHostId = useDesktopDialogStore((state) =>
    state.activeDialog === "report-issue" &&
    state.reportIssueDraftContext !== null &&
    state.reportIssueDraftContext.privateDiagnostics.environment.status !==
      "unavailable"
      ? state.reportIssueDraftContext.privateDiagnostics.environment.value
          .hostId
      : null,
  );
  const reported = useSupportContextRegistry(
    (state) => state.reportedEnvironment,
  );
  return reported !== null && reported.hostId === reportedHostId ? (
    <OpenReportRotations key={draftId} draftId={draftId} reported={reported} />
  ) : null;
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
  const newestFirst = secrets.toSorted((a, b) => b.updatedAt - a.updatedAt);
  const waiting = [...newestFirst];
  const tell = (): void =>
    setSupportReportedRotations({
      hostId,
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

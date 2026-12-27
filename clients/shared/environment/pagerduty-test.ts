import { z } from "zod";
import type { ConnectorServiceActionSnapshot } from "@traycer/protocol/environment/connector-installs";
import {
  environmentPath,
  parseSettings,
  readSettings,
  sendSettings,
  type EnvironmentCloud,
} from "./environment-cloud";

const time = z.string().datetime({ offset: true }).nullable();
const webhookReportSchema = z.object({
  installKey: z.string(),
  ownershipGeneration: z.string(),
  /** Anything but "on" is what the row says; a test doesn't change it. */
  state: z.string(),
  testAskedAt: time,
  testArrivedAt: time,
});

/** What became of PagerDuty's own test event on one connection. */
export type PagerDutyTestReport = z.infer<typeof webhookReportSchema>;

export type PagerDutyConnectionRef = Pick<
  NonNullable<ConnectorServiceActionSnapshot["install"]>,
  "installKey" | "ownershipGeneration"
>;

function webhookPath(environmentId: string): string {
  return `${environmentPath(environmentId)}/connector-services/pagerduty/webhook`;
}

/** Null when PagerDuty isn't connected there, and from an older server. */
export async function readPagerDutyTest(
  cloud: EnvironmentCloud,
  environmentId: string,
  signal: AbortSignal,
): Promise<PagerDutyTestReport | null> {
  const answer = await readSettings(
    cloud,
    webhookPath(environmentId),
    [],
    signal,
  );
  return answer.status === 404
    ? null
    : parseSettings(answer, webhookReportSchema);
}

/** Has PagerDuty send its test event again, for the connection the row showed. */
export async function askPagerDutyTest(
  cloud: EnvironmentCloud,
  environmentId: string,
  { installKey, ownershipGeneration }: PagerDutyConnectionRef,
): Promise<PagerDutyTestReport> {
  return parseSettings(
    await sendSettings(
      cloud,
      "POST",
      `${webhookPath(environmentId)}/ask-test`,
      { installKey, ownershipGeneration },
    ),
    webhookReportSchema,
  );
}

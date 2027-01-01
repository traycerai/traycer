import { z } from "zod";
import {
  DESKTOP_PRESENCE_ON_EXIT_VERDICTS,
  type DesktopPresenceOnExit,
} from "@traycer/protocol/config/desktop-presence";
import {
  isProcessStartIdentity,
  type ProcessStartIdentity,
} from "@traycer/protocol/host/lifecycle";
import {
  HOST_START_ORIGINS,
  type HostStartOrigin,
} from "../host-start-adoption/lifecycle-origin";

export const DESKTOP_PRESENCE_LIVENESS_VERDICTS = [
  "alive",
  "dead",
  "indeterminate",
] as const;
export type DesktopPresenceLiveness =
  (typeof DESKTOP_PRESENCE_LIVENESS_VERDICTS)[number];

export const SUPERVISOR_RUN_STATE_FILENAME = "supervisor-run.json";

/**
 * How this supervisor's run was admitted.
 *
 * - `granted` - an explicit start: a live parent CLI published an adoption
 *   proof and this supervisor consumed it (`origin` says who).
 * - `unattended` - a service-manager start with no proof: login, the service
 *   manager relaunching a supervisor whose crash budget ran out. The only
 *   admission the lifecycle policy can park.
 * - `foreground` - not a labelled service launch at all: `traycer host start`
 *   run by hand, a reclaim probe, or a legacy unlabelled launcher. Never
 *   parked.
 */
export const SUPERVISOR_RUN_ADMISSIONS = [
  "granted",
  "unattended",
  "foreground",
] as const;
export type SupervisorRunAdmission = (typeof SUPERVISOR_RUN_ADMISSIONS)[number];

/** A desktop presence as the supervisor last observed it. */
export interface ObservedDesktopPresence {
  readonly pid: number;
  readonly onExit: DesktopPresenceOnExit;
  readonly liveness: DesktopPresenceLiveness;
  readonly observedAt: string;
}

/**
 * The running supervisor's run ownership state, for `host status`, `host
 * doctor` and `host lifecycle get`.
 *
 * The CLI owns this file. Desktop reads only the supervisor identity when
 * checking for a successor during login item removal.
 *
 * Written at admission (and, later, whenever the policy observer changes
 * one of these facts); removed with `supervisor.json` on every supervisor
 * exit except one that owes a successor (77 / 76), which keeps it for that
 * successor to continue (`SupervisorRecordRemoval`,
 * `readInheritableRunOwnership`). `supervisorStartIdentity` is what lets a
 * reader tell this supervisor's record from one a killed supervisor left
 * behind under a pid the OS has since reused.
 *
 * - `adopted` - a live desktop presence has been observed during this run.
 *   Sticky: once desktop-owned, the run stays desktop-owned (lifecycle
 *   mechanics, "Run ownership").
 * - `lastPresence` - the last presence observation, or `null` when this run
 *   has not looked yet.
 */
export interface SupervisorRunState {
  readonly v: 1;
  readonly supervisorPid: number;
  readonly supervisorStartIdentity: ProcessStartIdentity | null;
  readonly admission: SupervisorRunAdmission;
  /** The grant's origin; `null` when not granted, or granted by an N-1 proof. */
  readonly origin: HostStartOrigin | null;
  readonly adopted: boolean;
  readonly lastPresence: ObservedDesktopPresence | null;
  readonly updatedAt: string;
}

const isoTimestamp = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)));

const supervisorRunStateSchema = z.object({
  v: z.literal(1),
  supervisorPid: z.number().int().positive(),
  supervisorStartIdentity: z
    .string()
    .refine((value) => isProcessStartIdentity(value))
    .nullable(),
  admission: z.enum(SUPERVISOR_RUN_ADMISSIONS),
  origin: z.enum(HOST_START_ORIGINS).nullable(),
  adopted: z.boolean(),
  lastPresence: z
    .object({
      pid: z.number().int().positive(),
      onExit: z.enum(DESKTOP_PRESENCE_ON_EXIT_VERDICTS),
      liveness: z.enum(DESKTOP_PRESENCE_LIVENESS_VERDICTS),
      observedAt: isoTimestamp,
    })
    .nullable(),
  updatedAt: isoTimestamp,
});

export function parseSupervisorRunStateText(
  text: string,
): SupervisorRunState | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = supervisorRunStateSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  return {
    v: 1,
    supervisorPid: data.supervisorPid,
    // Narrowed by the refinement above; the schema's static type is `string`.
    supervisorStartIdentity:
      data.supervisorStartIdentity !== null &&
      isProcessStartIdentity(data.supervisorStartIdentity)
        ? data.supervisorStartIdentity
        : null,
    admission: data.admission,
    origin: data.origin,
    adopted: data.adopted,
    lastPresence: data.lastPresence,
    updatedAt: data.updatedAt,
  };
}

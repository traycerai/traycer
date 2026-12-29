import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HarnessOption } from "../data/landing-options";
import { shallow } from "zustand/vanilla/shallow";
import type { ComposerToolbarValues } from "@/stores/composer/composer-toolbar-store";

export interface FirstSendIntent {
  readonly person: string | null;
  readonly payer: string | null;
  readonly team: string | undefined;
  readonly hostId: string | null;
  readonly revision: number;
  readonly folder: number;
  readonly chosen: boolean;
  readonly values: ComposerToolbarValues;
}

export interface FirstSend {
  readonly intent: FirstSendIntent;
  readonly settings: ChatRunSettings;
  // undefined until providers.list answers, null on an unscoped host.
  readonly environment: string | null | undefined;
  // undefined is unresolved. null is a confirmed Local login.
  readonly profile: string | null | undefined;
}

type Harnesses =
  | readonly Pick<HarnessOption, "id" | "available" | "availabilityPending">[]
  | undefined;

function availability(harnesses: Harnesses, id: string) {
  if (!harnesses) return undefined;
  const row = harnesses.find((h) => h.id === id);
  return row?.availabilityPending ? undefined : row?.available === true;
}

export function decideFirstSend(
  press: FirstSend,
  now: FirstSend & {
    readonly valid: boolean;
    readonly ready: boolean;
    readonly models: boolean;
    readonly harnesses: Harnesses;
    readonly confirmed: boolean;
  },
) {
  const { environment, profile } = now;
  const pick = press.intent.values.selection;
  const available = availability(now.harnesses, pick.harnessId);
  if (
    !now.valid ||
    available === false ||
    !shallow(press.intent, now.intent) ||
    (press.environment !== undefined && press.environment !== environment) ||
    (press.profile !== undefined && press.profile !== profile)
  )
    return null;
  if (!now.ready) return { send: false, profile, environment };
  if (profile === undefined) return null;
  if (!now.models || available === undefined)
    return { send: false, profile, environment };
  // Ignore provisional clamps, but never issue a different effective run.
  return now.confirmed &&
    shallow(now.settings, { ...press.settings, profileId: profile })
    ? { send: true, profile, environment }
    : null;
}

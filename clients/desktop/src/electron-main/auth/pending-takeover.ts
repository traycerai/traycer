import type { PersonalTakeover } from "@traycer-clients/shared/auth/personal-takeover";

export interface PendingTakeover {
  readonly scope: PersonalTakeover;
  readonly intentId: string;
  readonly pair: string;
}

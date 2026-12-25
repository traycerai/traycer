import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { KeptByDraft } from "../drafts/kept";

/** A Send that waits for its sandbox, so it still goes after a restart. */
export interface WaitingSend {
  readonly userId: string;
  /** Null until the draft's new sandbox was made. */
  readonly hostId: string | null;
  readonly name: string;
  /** The draft as it was sent. One edited since is not sent. */
  readonly typed: JsonContent;
  readonly settings: ChatRunSettings;
  readonly pressedAt: number;
}

/** A row leaves before its task is asked for, so none is ever asked for twice. */
export const waitingSends = new KeptByDraft<WaitingSend>("lab.sends.");

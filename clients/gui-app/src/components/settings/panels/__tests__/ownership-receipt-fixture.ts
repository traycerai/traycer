import type { OwnershipReceipt } from "@/components/settings/panels/host-overview-settings-card";

/** A receipt that holds nothing: for suites that never draw the line. */
export const NO_RECEIPT: OwnershipReceipt = {
  line: null,
  show: () => undefined,
  giveSent: () => () => undefined,
  give: null,
  attemptSeen: () => undefined,
  giveMet: () => undefined,
  askAgain: null,
  askedAgain: () => undefined,
};

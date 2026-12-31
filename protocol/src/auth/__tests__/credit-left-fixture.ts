import type {
  AuthenticatedUserCreditLeft,
  AuthenticatedUserTeamCreditLeft,
} from "@traycer/protocol/auth";
import type { CreditLeftLine, CreditLeftPart } from "../credit-left";

export const trial = {
  source: "trial",
  name: null,
  left: 2,
  endsAt: "2026-06-04T00:00:00.000Z",
  renewsAt: null,
} satisfies CreditLeftPart;
export const model: CreditLeftLine = {
  pays: "model",
  left: 2,
  low: false,
  parts: [trial],
};
export const anything: CreditLeftLine = {
  pays: "any",
  left: 45,
  low: false,
  parts: [
    {
      source: "plan",
      name: null,
      left: 45,
      endsAt: null,
      renewsAt: "2026-07-01T00:00:00.000Z",
    },
  ],
};
export const creditLeft: AuthenticatedUserCreditLeft = {
  total: 47,
  lines: [model, anything],
};
export const member: AuthenticatedUserTeamCreditLeft = {
  teamId: "team-1",
  total: 10.6,
  seat: { left: 10, renewsAt: null },
  budget: { left: 0.6, of: 3, low: true, renewsAt: "2026-06-15T00:00:00.000Z" },
};

import type {
  AuthenticatedUser,
  AuthenticatedUserCreditLeft,
  AuthenticatedUserTeamCreditLeft,
} from "@traycer/protocol/auth";
import {
  userSubscription,
  userWith,
  teamSubscription,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";

export const legacyUser = userWith(
  userSubscription({
    totalPlanCredits: 100,
    consumedFromPlan: 30,
    bonusCredits: 10,
    consumedFromBonus: 3,
    bundleRemaining: 9,
  }),
  [teamSubscription(20)],
);

export const trialLine: AuthenticatedUserCreditLeft["lines"][number] = {
  pays: "model",
  left: 2,
  low: true,
  parts: [
    {
      source: "trial",
      name: null,
      left: 2,
      endsAt: "2999-01-01T00:00:00.000Z",
      renewsAt: null,
    },
  ],
};

const creditLeft: AuthenticatedUserCreditLeft = {
  total: 88,
  lines: [
    trialLine,
    {
      pays: "any",
      left: 86,
      low: false,
      parts: [
        { source: "plan", name: null, left: 70, endsAt: null, renewsAt: null },
        { source: "bonus", name: null, left: 7, endsAt: null, renewsAt: null },
        { source: "bundle", name: null, left: 9, endsAt: null, renewsAt: null },
      ],
    },
  ],
};
export const teamCreditLeft: AuthenticatedUserTeamCreditLeft[] = [
  {
    teamId: "team-1",
    total: 23,
    seat: { left: 20, renewsAt: null },
    budget: {
      left: 3,
      of: 15,
      low: true,
      renewsAt: "2999-02-01T00:00:00.000Z",
    },
  },
];
export const fundedUser: AuthenticatedUser = {
  ...legacyUser,
  creditLeft,
  teamCreditLeft,
};

export const sharedUser: AuthenticatedUser = {
  ...fundedUser,
  teamCreditLeft: [
    {
      ...teamCreditLeft[0],
      account: {
        total: 9,
        lines: [
          {
            pays: "any",
            left: 9,
            low: false,
            parts: [creditLeft.lines[1].parts[2]],
          },
        ],
      },
    },
  ],
};

import { act } from "@testing-library/react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { expect, vi } from "vitest";
import {
  userWith,
  userSubscription,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { budgetCatalogue } from "@/lib/sandboxes/__tests__/sandbox-catalogue-fixture";
import * as signIn from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { sharedComposerMocks } from "./landing-composer-real-actions-harness-core";

function account(totalPlanCredits: number) {
  return userWith(
    userSubscription({
      totalPlanCredits,
      consumedFromPlan: 0,
      bonusCredits: 0,
      consumedFromBonus: 0,
      bundleRemaining: 0,
    }),
    [],
  );
}

/** Refresh the query's render-time data independently of the balance Send read. */
export function watchCredit(cleanup: Array<() => void>) {
  const { host } = sharedComposerMocks();
  host.poolCatalogue = budgetCatalogue(1000);
  const funded = account(1000);
  const short = account(0);
  host.poolUser = funded;
  const checked = Promise.withResolvers<string | undefined>();
  const useCheck = signIn.useStagedSendSignInCheck;
  const balance = createStore(() => funded);
  let reads = 0;
  const spy = vi
    .spyOn(signIn, "useStagedSendSignInCheck")
    .mockImplementation(function useBalance(input) {
      useStore(balance);
      const gate = useCheck(input);
      return {
        ...gate,
        beforeSend: async (stage) => {
          const read = ++reads;
          const reason = await gate.beforeSend(stage);
          if (read === 2) {
            checked.resolve(reason?.message);
          }
          return reason;
        },
      };
    });
  cleanup.push(() => spy.mockRestore());
  return {
    short: () => {
      host.authUserRefetch.mockResolvedValueOnce({
        data: short,
        isError: false,
      });
      host.poolUser = short;
      act(() => balance.setState(short));
    },
    refresh: async () => {
      expect(await checked.promise).toMatch(/credit/i);
      host.poolUser = funded;
      act(() => balance.setState(funded));
    },
  };
}

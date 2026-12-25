import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PERSONAL_LEAVE_ACCOUNTS,
  PERSONAL_LEAVE_GUIDANCE,
  PERSONAL_LEAVE_NOT_NEEDED,
  PERSONAL_LEAVE_SIGNED_IN,
  PERSONAL_LEAVE_SKIPPED_SHARED,
  personalLeaveSameAccount,
  personalLeaveSkipped,
} from "@/components/settings/move/personal-leave-copy";
import {
  SIGN_IN_TEXT,
  SIGN_IN_UNPROVEN_TEXT,
  differentAccountText,
  profileNotChangedText,
} from "@/components/providers/profile-sync-copy";
import { profileAuthStatusText } from "@/components/providers/provider-profile-model";
import { providerDisplayName } from "@/lib/provider-ordering";
import { PERSON_NOTICE_TEXT } from "@traycer-clients/shared/providers/profile-status";
import {
  PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
  providerProfileSchema,
} from "@traycer/protocol/host/provider-schemas";
import { requestWithin } from "../../../create/creation";
import { toast } from "../../../shell/toast";
import { Group, Row, rpc, type Remote } from "../../controls";
import type { Answer } from "../hosts/live";
import { SmallButton, useAsked } from "./parts";
import type {
  ProfileResults,
  ProfileSignIns,
  StaleSignIns,
} from "./reference/confirm";
import {
  leaveAddress,
  sameAccounts,
  signedInRows,
  unkeptSignInLines,
  type LeaveRow,
  type LeaveState,
  type LeaveStates,
} from "./reference/leave";

const STOP_RESULTS_READ_MS = 2_000;

/** Signs one provider account in on the computer that is leaving Personal. */
export type LeaveSignIn = (request: {
  readonly remote: Remote;
  readonly row: LeaveRow;
  readonly onSettled: (state: LeaveState) => void;
}) => void;

/** A finished sign-in the computer holds until the move takes or drops it. */
interface HeldSignIn {
  readonly providerId: LeaveRow["providerId"];
  readonly holderId: string;
}

/** The sign-ins one send carries; an answer that never comes keeps them. */
export interface SubmittedSignIns {
  /** The send did not happen, so the sheet holds them again. */
  readonly giveBack: () => void;
  /** Lets go of every one the computer did not use. */
  readonly settle: (results: ProfileResults) => void;
}

export interface LeaveAccounts {
  readonly states: LeaveStates;
  readonly change: (row: LeaveRow, state: LeaveState | null) => void;
  readonly submit: (choices: ProfileSignIns) => SubmittedSignIns;
  readonly releaseStale: (stale: StaleSignIns) => void;
}

export function useLeaveAccounts(remote: Remote | null): LeaveAccounts {
  const [states, setStates] = useState<LeaveStates>(() => new Map());
  const held = useRef(new Map<string, HeldSignIn>());
  const open = useRef(true);
  const release = useCallback(
    ({ providerId, holderId }: HeldSignIn) => {
      if (remote === null) return;
      rpc(remote, "providers.cancelLogin", {
        providerId,
        profileId: null,
        holderId,
      }).catch(() => undefined);
    },
    [remote],
  );
  useEffect(() => {
    const signIns = held.current;
    open.current = true;
    return () => {
      open.current = false;
      for (const signIn of signIns.values()) release(signIn);
      signIns.clear();
    };
  }, [release]);
  return {
    states,
    change(row, state) {
      const address = leaveAddress(row);
      if (state?.kind === "signed-in" && state.holderId !== null)
        held.current.set(address, {
          providerId: row.providerId,
          holderId: state.holderId,
        });
      setStates((current) => {
        const next = new Map(current);
        if (state === null) next.delete(address);
        else next.set(address, state);
        return next;
      });
    },
    submit(choices) {
      const submitted = new Map<string, HeldSignIn>();
      for (const choice of choices) {
        if (choice.signIn.kind !== "signed-in") continue;
        const address = leaveAddress(choice);
        const signIn = held.current.get(address);
        if (signIn === undefined) continue;
        held.current.delete(address);
        submitted.set(address, signIn);
      }
      return {
        giveBack() {
          for (const [address, signIn] of submitted) {
            if (open.current && !held.current.has(address))
              held.current.set(address, signIn);
            else release(signIn);
          }
        },
        settle(results) {
          for (const [address, signIn] of submitted) {
            const result = results.find(
              (entry) => leaveAddress(entry) === address,
            );
            if (result === undefined || result.signIn === "skipped")
              release(signIn);
          }
        },
      };
    },
    releaseStale(stale) {
      const next = new Map(states);
      for (const entry of stale) {
        const address = leaveAddress(entry);
        const state = states.get(address);
        if (
          state?.kind !== "signed-in" ||
          state.admissionId !== entry.admissionId
        )
          continue;
        const signIn = held.current.get(address);
        if (signIn !== undefined) release(signIn);
        held.current.delete(address);
        next.delete(address);
      }
      setStates(next);
    },
  };
}

/** Says how a sign-in the computer is still installing ends. */
async function followSignIn(remote: Remote, row: LeaveRow) {
  toast({ message: `${row.label}: ${PERSON_NOTICE_TEXT.waiting}` });
  let count: number | null = null;
  let profileId = row.profileId;
  while (!remote.signal.aborted) {
    const answer: Answer<"providers.awaitLogin"> = await requestWithin(
      remote,
      "providers.awaitLogin",
      { providerId: row.providerId, profileId, lastSeenReaderCount: count },
      PROVIDERS_AWAIT_LOGIN_RESPONSE_BUDGET_MS,
    );
    if (answer.installation) {
      count = answer.installation.count;
      profileId = answer.installation.admissionId;
      continue;
    }
    const profile = answer.state?.profiles.find(
      (item) => item.profileId === row.profileId,
    );
    if (profile !== undefined)
      toast({
        message: `${row.label}: ${profileAuthStatusText(providerProfileSchema.parse(profile))}`,
      });
    return;
  }
}

/** Says what became of the sign-ins a finished move carried. */
export function sayLeaveResults(
  remote: Remote,
  rows: readonly LeaveRow[],
  states: LeaveStates,
  results: ProfileResults,
) {
  const signedIn = signedInRows(rows, states);
  for (const message of unkeptSignInLines(results, signedIn))
    toast({ message });
  for (const row of signedIn) {
    const result = results.find(
      (item) => leaveAddress(item) === leaveAddress(row),
    );
    if (result?.signIn === "installation-pending")
      followSignIn(remote, row).catch(() => undefined);
  }
}

/** The same, for a move or a stop whose own answer never came. */
export async function sayLeaveResultsLater(
  remote: Remote,
  rows: readonly LeaveRow[],
  states: LeaveStates,
) {
  const signedIn = signedInRows(rows, states);
  if (signedIn.length === 0) return;
  while (!remote.signal.aborted) {
    const status = await rpc(remote, "environment.status", {});
    const results = status.stoppedAt === null ? null : status.stopResults;
    if (results?.state !== "pending") {
      const ended = results?.state === "ended" ? results.profileResults : [];
      for (const message of unkeptSignInLines(ended, signedIn))
        toast({ message });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, STOP_RESULTS_READ_MS));
  }
}

function detailOf(
  row: LeaveRow,
  state: LeaveState | undefined,
  same: string | undefined,
): string {
  const provider = providerDisplayName(row.providerId);
  return [
    provider,
    same !== undefined && personalLeaveSameAccount(same),
    row.signIn === "not-needed" && PERSONAL_LEAVE_NOT_NEEDED,
    state?.kind === "signed-in" && PERSONAL_LEAVE_SIGNED_IN,
    state?.kind === "skip" &&
      (row.shared
        ? PERSONAL_LEAVE_SKIPPED_SHARED
        : personalLeaveSkipped(provider)),
    state?.kind === "account-mismatch" && differentAccountText(row.label),
    state?.kind === "account-unproven" &&
      `${SIGN_IN_UNPROVEN_TEXT}\n${profileNotChangedText(row.label)}`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The provider accounts that stay on a computer leaving Personal. */
export function LeaveAccountsGroup({
  remote,
  rows,
  accounts,
  signIn,
  busy,
}: {
  remote: Remote;
  rows: readonly LeaveRow[];
  accounts: LeaveAccounts;
  /** Null where this app cannot sign a provider account in. */
  signIn: LeaveSignIn | null;
  busy: boolean;
}) {
  const providers = useAsked(
    useCallback(
      () => rpc(remote, "providers.list", { native: null }),
      [remote],
    ),
  );
  const same = useMemo(
    () => sameAccounts(rows, providers.data?.providers ?? []),
    [rows, providers.data],
  );
  const offered = rows.some((row) => row.signIn === "offered");
  const actionsOf = (row: LeaveRow, state: LeaveState | undefined) => {
    if (row.signIn === "not-needed" || state?.kind === "signed-in") return [];
    if (state?.kind === "skip")
      return [{ label: "Undo", onPress: () => accounts.change(row, null) }];
    const skip = {
      label: "Skip",
      onPress: () => accounts.change(row, { kind: "skip" }),
    };
    if (signIn === null) return [skip];
    const onSettled = (next: LeaveState) => accounts.change(row, next);
    return [
      {
        label: SIGN_IN_TEXT,
        onPress: () => signIn({ remote, row, onSettled }),
      },
      skip,
    ];
  };
  return (
    <Group
      title={PERSONAL_LEAVE_ACCOUNTS}
      footer={
        offered &&
        (signIn === null
          ? "Signing in from here isn’t available in this build."
          : PERSONAL_LEAVE_GUIDANCE)
      }
    >
      {rows.map((row) => {
        const address = leaveAddress(row);
        const state = accounts.states.get(address);
        return (
          <Row
            key={address}
            label={row.label}
            detail={detailOf(row, state, same.get(address))}
          >
            {actionsOf(row, state).map(({ label, onPress }) => (
              <SmallButton
                key={label}
                label={label}
                hint={row.label}
                disabled={busy}
                onPress={onPress}
              />
            ))}
          </Row>
        );
      })}
    </Group>
  );
}

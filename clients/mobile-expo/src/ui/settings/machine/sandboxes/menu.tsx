import { impactAsync, ImpactFeedbackStyle } from "expo-haptics";
import type { SFSymbol } from "expo-symbols";
import { Alert, Linking } from "react-native";
import {
  sandboxAddCreditsUrl,
  sandboxGiveAnotherLabel,
  sandboxRowMenu,
  sandboxWaitMenu,
  type SandboxRowMenuGroup,
  type SandboxRowMenuItem,
} from "@/lib/sandboxes/sandbox-row-lines";
import { alreadyDestroyedLine } from "@/lib/sandboxes/sandbox-strings";
import { sandboxGuestConfigFailureReason } from "@/components/hosts/sandbox-card-model";
import type {
  SandboxLifecycleVerb,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import { environment } from "../../../auth/environment";
import { toast } from "../../../shell/toast";
import { useSettings } from "../../frame";
import { useCell } from "../cell";
import { askStop, askSuspend, askSuspendAnyway, type Asked } from "./confirm";
import { createFailure, failureReason } from "./failure";
import {
  maySuspendAnyway,
  refusedInUse,
  useSandboxService,
  type NamedRow,
  type RowView,
} from "./model";
import { DestroySkipped, SignInNeeded } from "./service";
import { DestroySheet, IdleSheet, KeepSheet, RenameSheet } from "./sheets";
import {
  useAutomationTerminal,
  useOpenTerminals,
  useStartElsewhere,
  useStartOn,
} from "./terminal";

const symbols: Record<SandboxRowMenuItem, SFSymbol> = {
  suspend: "moon",
  "suspend-anyway": "moon",
  resume: "play",
  start: "play",
  stop: "stop",
  keep: "bookmark",
  retry: "arrow.clockwise",
  "retry-failed": "arrow.clockwise",
  "retry-applying": "arrow.clockwise",
  "repair-setup": "wrench.and.screwdriver",
  "add-credits": "creditcard",
  "open-tab": "square.and.pencil",
  "open-terminal": "terminal",
  "choose-another-host": "desktopcomputer",
  "give-another": "calendar.badge.plus",
  "cancel-wait": "xmark",
  rename: "pencil",
  "idle-settings": "timer",
  destroy: "trash",
};

export const menuSymbol = (item: SandboxRowMenuItem) => symbols[item];

export function askSignIn() {
  Alert.alert(new SignInNeeded().message);
}

/** Repairs a sandbox's own setup and says what came of it. */
export function useRepairSetup(): (row: SandboxSummary) => void {
  const service = useSandboxService();
  return (row) => {
    if (service.account === null) {
      askSignIn();
      return;
    }
    void impactAsync(ImpactFeedbackStyle.Medium);
    service.repairSetup(row).then(
      (answer) => {
        if (answer === null) return;
        toast(
          answer.guestConfigured
            ? { message: "Sandbox setup repaired", tone: "success" }
            : {
                message: `Sandbox setup is still failing. ${sandboxGuestConfigFailureReason(answer.guestConfigFailureReason)}`,
                tone: "error",
              },
        );
      },
      () =>
        toast({
          message: "Couldn't repair this sandbox's setup.",
          tone: "error",
        }),
    );
  };
}

/**
 * The verbs one sandbox offers now, in the reference's groups and order. An
 * item with nothing to run is left out.
 */
export function useSandboxMenu(
  { row, name }: NamedRow,
  view: RowView,
): readonly SandboxRowMenuGroup[] {
  const service = useSandboxService();
  const { present } = useSettings();
  const catalogue = useCell(service.catalogue);
  const { now, sessions, credits } = view.input;
  const signedIn = service.account !== null;
  const repair = useRepairSetup();
  const startOn = useStartOn();
  const startElsewhere = useStartElsewhere();
  const openTerminals = useOpenTerminals(credits);
  const automation = useAutomationTerminal(row.id, credits);
  const asked: Asked = {
    row,
    name,
    report: sessions,
    credits,
    catalogue: catalogue.data,
  };
  const write = (send: () => void) => () => {
    if (!signedIn) {
      askSignIn();
      return;
    }
    void impactAsync(ImpactFeedbackStyle.Medium);
    send();
  };
  const run = (verb: SandboxLifecycleVerb) =>
    write(() => void service.run(row, verb, null));
  const suspend = () =>
    askSuspend(asked, (press) =>
      write(() => void service.run(row, "suspend", press))(),
    );
  const stop = () => askStop(asked, now, run("stop"));
  const destroy = () => {
    if (!signedIn) {
      askSignIn();
      return;
    }
    present({
      title: `Destroy ${name}?`,
      body: <DestroySheet row={row} name={name} />,
      detents: "fit",
    });
  };

  if (view.wait !== null) {
    const operationId = view.wait;
    return sandboxWaitMenu(
      write(() => void service.cancelWake(row.id, operationId)),
    );
  }

  const { refused } = view;
  // A Destroy that was skipped is over, so there is nothing to retry.
  const verb =
    refused === null || refused.error instanceof DestroySkipped
      ? null
      : refused.verb;
  // A Destroy, and a Stop of a team's Automations, cannot be taken back, so a
  // Retry of either asks again.
  const retryRefused =
    verb === null
      ? null
      : verb === "destroy"
        ? destroy
        : verb === "stop" && row.kind === "automation"
          ? stop
          : run(verb);
  const giveAnother = async () => {
    try {
      const outcome = await service.patch(row.id, {
        displayName: null,
        idleMinutes: null,
        destroyAfterRestingMinutes: row.destroyAfterRestingMinutes,
      });
      if (outcome === "gone") Alert.alert(alreadyDestroyedLine(name));
    } catch (error) {
      Alert.alert(
        "Couldn't save the sandbox's settings.",
        (error instanceof Error
          ? failureReason(error, credits, view.offersCredits)
          : null) ?? undefined,
      );
    }
  };

  return sandboxRowMenu({
    actions: view.actions,
    failedVerb: verb,
    addCredits: row.state === "failed" ? null : view.addCredits,
    giveAnother:
      row.state === "failed" ? null : sandboxGiveAnotherLabel(row, now),
    setupFailed: view.input.setupFailed !== null && row.kind !== "automation",
    runs: {
      suspend,
      "suspend-anyway":
        refusedInUse(refused) && maySuspendAnyway(row)
          ? () =>
              askSuspendAnyway(
                asked,
                write(
                  () => void service.run(row, "suspend", { kind: "force" }),
                ),
              )
          : null,
      resume: run("resume"),
      start: run("start"),
      stop,
      keep: () =>
        present({
          title: `Keep ${name}?`,
          body: <KeepSheet row={row} credits={credits} />,
          detents: "fit",
        }),
      retry:
        row.kind === "automation"
          ? write(automation.retry)
          : credits === null
            ? null
            : write(() => {
                service.recreate(row).catch((error: unknown) => {
                  Alert.alert(
                    "Couldn't create the sandbox.",
                    createFailure(error, credits, view.offersCredits),
                  );
                });
              }),
      "retry-failed": retryRefused,
      "retry-applying": write(() => void service.retrySettings(row)),
      "repair-setup": () => repair(row),
      "add-credits":
        credits === null
          ? null
          : () => {
              service.noteCreditsOpened(row.id);
              void Linking.openURL(
                sandboxAddCreditsUrl(environment.signInUrl, credits),
              );
            },
      "open-tab": () => startOn(row.hostId),
      "open-terminal": write(() => {
        if (row.kind === "automation") automation.open();
        else openTerminals(row);
      }),
      "choose-another-host":
        view.input.setupFailed === null
          ? null
          : () => startElsewhere(row.hostId),
      rename: () =>
        present({
          title: `Rename ${name}`,
          body: <RenameSheet row={row} />,
          detents: "fit",
        }),
      "idle-settings": () =>
        present({
          title: `Idle settings for ${name}`,
          body: <IdleSheet row={row} />,
          detents: "fit",
        }),
      "give-another": write(() => void giveAnother()),
      destroy,
    },
  });
}

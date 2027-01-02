import type { SendPreview } from "@traycer/protocol/environment/environment-operations";
import { SettingsPageLoading } from "../settings-page-loading";
import { useState, type ReactNode } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { CLOUD_UNAVAILABLE_MESSAGE } from "@traycer-clients/shared/environment/environment-cloud";
import { stagedSandboxCreateRequest } from "@traycer-clients/shared/sandboxes/staged-sandbox-request";
import { environmentLabel } from "@/components/environments/environment-view";
import type { TaskHome } from "@/components/environments/task-environment-context";
import { SandboxShapeSheet } from "@/components/hosts/sandbox-shape-sheet";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogHeader,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import { useSandboxCreate } from "@/hooks/sandboxes/use-sandbox-create-mutation";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useConfigurationSandboxDefaults } from "@/hooks/sandboxes/use-sandbox-defaults";
import { canCreateInSandboxHome } from "@/lib/sandboxes/scoped-sandbox";
import { useSandboxOffer } from "@/hooks/sandboxes/use-sandbox-offer";
import {
  configurationStageShape,
  STAGE_DEFAULT_IDLE_MINUTES,
  type StageShape,
  type StageConfiguration,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  sandboxOsLabel,
  sandboxSizeLabel,
} from "@/lib/sandboxes/sandbox-strings";
import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { NewSandboxElsewhere } from "./sandbox-environment";
import { HostSwitcherNewSandbox } from "../host-scope/host-switcher-new-sandbox";
import type { SandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import { SandboxPlacementContext } from "./sandbox-placement-context";

export function SandboxPlacementProvider({
  home,
  configurations,
  children,
}: {
  home: TaskHome | undefined;
  configurations: SandboxConfigurations;
  children: ReactNode;
}) {
  const [name, show] = useState<string | null>(null);
  const [id, select] = useState<string | null>(null);
  if (!home) return children;
  const destinations = configurations.configurations.flatMap(({ scope }) =>
    scope && scope.id !== home.id && canCreateInSandboxHome(scope)
      ? [scope]
      : [],
  );
  const destination =
    id === null
      ? destinations.at(0)
      : destinations.find((row) => row.id === id);
  const close = () => {
    show(null);
    select(null);
  };
  return (
    <SandboxPlacementContext value={{ home, open: destination ? show : null }}>
      {children}
      {name !== null && destination ? (
        <NewSandboxElsewhere home={home} sandboxName={name} onClose={close}>
          <Select value={destination.id} onValueChange={select}>
            <SelectTrigger size="xs" aria-label="Sandbox configuration">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {destinations.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {environmentLabel(item)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <SandboxOffer
            key={destination.id}
            home={destination}
            retry={null}
            close={close}
          />
        </NewSandboxElsewhere>
      ) : null}
    </SandboxPlacementContext>
  );
}

export function ScopedSandboxRetry({
  home,
  summary,
  close,
}: {
  home: TaskHome;
  summary: SandboxSummary;
  close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Try again</DialogTitle>
          <DialogDescription>
            {summary.displayName} · {environmentLabel(home)}
          </DialogDescription>
        </DialogHeader>
        <SandboxOffer home={home} retry={summary} close={close} />
      </DialogContent>
    </Dialog>
  );
}

function SandboxOffer({
  home,
  retry,
  close,
}: {
  home: TaskHome;
  retry: SandboxSummary | null;
  close: () => void;
}) {
  const catalogue = useSandboxCatalogue(true).data;
  const { read } = useConfigurationSandboxDefaults(home.id);
  const defaults = read?.kind === "ready" ? read.value.defaults : null;
  const [custom, update] = useState<StageShape | null>(null);
  const [name, rename] = useState(() =>
    stagedSandboxName(retry?.displayName ?? ""),
  );
  const [editing, edit] = useState(false);
  const initial = catalogue
    ? configurationStageShape(catalogue, defaults)
    : null;
  const shape = retry ? retryShape(retry) : (custom ?? initial);
  const { answer, query } = useSandboxOffer(home, shape);

  if (!answer || !shape)
    return query.isFetching ? (
      <SettingsPageLoading />
    ) : (
      <div role="status">
        {CLOUD_UNAVAILABLE_MESSAGE}{" "}
        <Button
          type="button"
          variant="link"
          onClick={() => void query.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  if ("kind" in answer)
    return (
      <p role="alert">
        {home.name} has reached its spending limit for this month.
        {answer.contacts.length > 0
          ? ` ${answer.contacts.join(", ")} can raise it.`
          : null}
      </p>
    );
  const configuration: StageConfiguration = home.personal
    ? { kind: "personal" }
    : { kind: "team", teamId: home.ownerId, teamName: home.owner };
  return (
    <>
      <QuotedOffer
        answer={answer}
        shape={shape}
        home={home}
        name={name}
        configuration={configuration}
        retry={!!retry}
        close={close}
        customize={() => edit(true)}
      />
      {editing ? (
        <SandboxShapeSheet
          open
          onOpenChange={edit}
          initialShape={shape}
          initialName={name}
          configuration={configuration}
          defaults={defaults}
          initialAccount={null}
          chatAccount={null}
          context={{
            audience: home.personal ? "private" : "shared",
            reachHost: null,
          }}
          onUseShape={(next, label) => {
            update(next);
            rename(stagedSandboxName(label));
          }}
        />
      ) : null}
    </>
  );
}

function QuotedOffer({
  answer,
  shape,
  home,
  name,
  configuration,
  retry,
  close,
  customize,
}: {
  answer: SendPreview;
  shape: StageShape;
  home: TaskHome;
  name: string;
  configuration: StageConfiguration;
  retry: boolean;
  close: () => void;
  customize: () => void;
}) {
  const create = useSandboxCreate("toast", false);
  const quote = answer.quote;
  if (!quote) return <p role="alert">{CLOUD_UNAVAILABLE_MESSAGE}</p>;
  const submit = () => {
    if (create.isPending || answer.expiresAtMs <= Date.now()) return false;
    const request = stagedSandboxCreateRequest(
      shape,
      name,
      home.id,
      null,
      answer.operation.operationId,
      undefined,
    );
    create.mutate(
      { preview: answer, request, teamName: home.personal ? null : home.owner },
      { onSuccess: close },
    );
    return false;
  };
  const rate = quote.pricePerHour + " credits per hour";
  const size = sandboxSizeLabel(shape.cpus, shape.memoryMb, null);
  const payer = answer.payerName + " credits";
  return (
    <>
      <div className="text-ui-sm text-muted-foreground">
        {sandboxOsLabel(shape.os)} · {size} · {rate}
        {answer.remaining === null
          ? ""
          : " · " +
            Number(answer.remaining) / 1_000_000 +
            " credits left this month"}
      </div>
      {retry ? (
        <div className="flex items-center justify-between">
          <span>{payer}</span>
          <Button disabled={create.isPending} onClick={submit}>
            Try again
          </Button>
        </div>
      ) : (
        <HostSwitcherNewSandbox
          disabled={create.isPending}
          onDismiss={close}
          keepOpenOnShape
          composer={{
            newRows: [
              {
                configurationKey: home.id,
                configuration,
                label: "New sandbox",
                subLine: rate,
                payer,
                terms: [
                  ["System", sandboxOsLabel(shape.os)],
                  ["Size", size],
                  ["While awake", rate],
                ],
                disabled: false,
              },
            ],
            rememberedConfigurationKey: home.id,
            stagedConfigurationKey: null,
            stagedBusy: create.isPending,
            onPickNew: submit,
            onOpenShape: customize,
          }}
        />
      )}
    </>
  );
}

function retryShape(row: SandboxSummary): StageShape {
  const { os, cpus, memoryMb, diskMb, region, destroyAfterRestingMinutes } =
    row;
  return {
    os,
    cpus,
    memoryMb,
    diskMb,
    region,
    destroyAfterRestingMinutes,
    idleMinutes: row.idleMinutes ?? STAGE_DEFAULT_IDLE_MINUTES,
  };
}

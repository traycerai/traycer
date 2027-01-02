import { stagedSandboxName } from "@/lib/sandboxes/staged-sandbox-name";
import { useId, useRef, useState, type ReactNode } from "react";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import type {
  SandboxCatalogue,
  SandboxCatalogueProvider,
  SandboxOs,
  SandboxShapeRung,
} from "@traycer/protocol/host/sandbox-control";
import { AddCreditsLink } from "@/components/composer/add-credits-link";
import {
  SandboxPeriodInput,
  SleepNotice,
} from "@/components/hosts/sandbox-period-input";
import { SandboxSizeOption } from "@/components/hosts/sandbox-size-option";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { declineListSearchAutoFocus } from "@/hooks/ui/decline-list-search-autofocus";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { TYPED_PHONE_SHEET_CLASSES } from "@/components/ui/phone-sheet";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { useRefreshPickerBalances } from "@/hooks/sandboxes/use-refresh-picker-balances";
import { useTeamBundleBalances } from "@/hooks/sandboxes/use-team-bundle-balances";
import { useAccountCredits } from "@/hooks/sandboxes/use-account-credits";
import { useDefaultTraycerAccount } from "@/hooks/traycer-accounts/use-traycer-accounts";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxGetReadiness } from "@/hooks/sandboxes/use-sandbox-get-readiness-query";
import { shownShortfallMc } from "@/lib/buying/buying-offer";
import {
  creditsOfAccount,
  payerChoiceValue,
  payerOfChoice,
} from "@/lib/sandboxes/sandbox-payer";
import {
  roundSandboxShape,
  sandboxShapeProblem,
} from "@/lib/sandboxes/sandbox-pricing";
import {
  SANDBOX_PERIOD_LABEL,
  programDraft,
  programRefusal,
  sandboxPeriodDraft,
  sandboxPeriodMinutes,
  sandboxPeriodRefusal,
  type SandboxPeriodDraft,
  type SandboxPeriodKind,
} from "@/lib/sandboxes/sandbox-row-lines";
import {
  shapeDisclosures,
  priceClause,
  type ShapeSheetContext,
  defaultShapeRung,
  rememberedOrConfigurationStageShape,
  selectableStageRungs,
  stageBalanceMc,
  stageConfigurationCopy,
  stageCreditShortfallMc,
  stageNeedsCredits,
  stagePrice,
  stageProviderFor,
  stageProviderForShape,
  stageQuotedSize,
  stageRungForSize,
  type SandboxConfigurationDefaults,
  type StageConfiguration,
  type StagePrice,
  type StageShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  DISK_SET_BY_SIZE,
  NO_DESKTOP_ON_WINDOWS,
  SANDBOXES_CANT_BE_CREATED,
  SHAPE_SHEET_NOTE,
  TEAM_ACCOUNT_UNAVAILABLE,
  USE_THESE_SETTINGS,
  awakePriceDollars,
  configurationLabel,
  diskOutOfRangeLine,
  formatSandboxDollars,
  newSandboxRowLabel,
  paidFromLabel,
  restingRateDollars,
  sandboxGrowthLabel,
  sandboxOsLabel,
  sandboxShapeLabel,
  sentenceCase,
  wakeString,
} from "@/lib/sandboxes/sandbox-strings";
import { CHOOSE_ANOTHER_ACCOUNT_HINT } from "@/lib/traycer-accounts/traycer-account-hint";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";

const MB_PER_GIB = 1024;
const NAME_MAX_LENGTH = 191;

/**
 * The New row's gear (and the staged chip's): the staged create's shape,
 * name, payer, region and idle and resting periods, costs and access.
 * `Use these settings` writes the stage and the
 * person's remembered pick for this configuration; nothing is created, and
 * the configuration's shared defaults are never written from here.
 */
export function SandboxShapeSheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly configuration: StageConfiguration;
  /** The configuration's defaults, `null` for none: what an unset gear opens on. */
  readonly defaults: SandboxConfigurationDefaults | null;
  /**
   * The staged shape, else the person's remembered one; `null`, or one the
   * catalogue no longer offers, opens on the configuration's defaults.
   */
  readonly initialShape: StageShape | null;
  readonly initialName: string;
  /** Who was chosen to pay for the staged one; `null` for no choice. */
  readonly initialAccount: AccountContext | null;
  /** The account the Traycer chat it is for names, which pays by default. */
  readonly chatAccount: AccountContext | null;
  readonly context: ShapeSheetContext;
  /** `account` is who was chosen to pay, `null` where the default was left. */
  readonly onUseShape: (
    shape: StageShape,
    name: string,
    wakeString: string | null,
    account: AccountContext | null,
  ) => void;
}): ReactNode {
  const copy = stageConfigurationCopy(props.configuration);
  const returnFocus = useRef<HTMLElement | null>(null);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className={cn(
          "flex w-[min(92vw,31rem)] flex-col sm:max-w-[min(92vw,31rem)]",
          TYPED_PHONE_SHEET_CLASSES,
        )}
        data-phone-sheet=""
        data-mobile-shell-touch-scope=""
        data-testid="sandbox-shape-sheet"
        onOpenAutoFocus={(event) => {
          returnFocus.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          declineListSearchAutoFocus(event);
        }}
        onCloseAutoFocus={(event) => {
          if (returnFocus.current?.isConnected) {
            event.preventDefault();
            returnFocus.current.focus();
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{newSandboxRowLabel(copy)}</DialogTitle>
        </DialogHeader>
        {props.open ? <ShapeSheetBody {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ShapeSheetBody(props: {
  readonly onOpenChange: (open: boolean) => void;
  readonly configuration: StageConfiguration;
  readonly defaults: SandboxConfigurationDefaults | null;
  readonly initialShape: StageShape | null;
  readonly initialName: string;
  /** Who was chosen to pay for the staged one; `null` for no choice. */
  readonly initialAccount: AccountContext | null;
  /** The account the Traycer chat it is for names, which pays by default. */
  readonly chatAccount: AccountContext | null;
  readonly context: ShapeSheetContext;
  readonly onUseShape: (
    shape: StageShape,
    name: string,
    wakeString: string | null,
    account: AccountContext | null,
  ) => void;
}): ReactNode {
  const catalogue = useSandboxCatalogue(true);
  if (catalogue.isPending) {
    return (
      <div className="flex items-center gap-2 text-ui-sm text-muted-foreground max-[28rem]:pb-safe-bottom">
        <AgentSpinningDots
          className={undefined}
          testId="sandbox-shape-sheet-loading"
          variant={undefined}
        />
        <DialogDescription>Loading sizes and regions…</DialogDescription>
      </div>
    );
  }
  if (catalogue.isError) {
    return (
      <div className="flex flex-col items-start gap-2 max-[28rem]:pb-safe-bottom">
        <DialogDescription>{catalogue.error.message}</DialogDescription>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void catalogue.refetch()}
        >
          Try again
        </Button>
      </div>
    );
  }
  const shape = rememberedOrConfigurationStageShape(
    catalogue.data,
    props.initialShape,
    props.defaults,
  );
  if (shape === null) {
    return (
      <div className="max-[28rem]:pb-safe-bottom">
        <DialogDescription>{SANDBOXES_CANT_BE_CREATED}</DialogDescription>
      </div>
    );
  }
  return (
    <ShapeSheetForm
      catalogue={catalogue.data}
      initialShape={shape}
      initialName={props.initialName}
      initialAccount={props.initialAccount}
      chatAccount={props.chatAccount}
      configuration={props.configuration}
      context={props.context}
      onCancel={() => props.onOpenChange(false)}
      onUseShape={(next, name, wake, account) => {
        props.onUseShape(next, name, wake, account);
        props.onOpenChange(false);
      }}
    />
  );
}

interface ShapeForm {
  readonly name: string;
  readonly os: SandboxOs;
  readonly cpus: string;
  readonly memoryGb: string;
  readonly diskGb: string;
  /** Disk to restore after a fixed rung uses its listed disk. */
  readonly growingDiskGb: string;
  readonly region: string;
  readonly programs: SandboxPeriodDraft;
  readonly idle: SandboxPeriodDraft;
  readonly resting: SandboxPeriodDraft;
}

/** Idle has no never, so a stored `0` opens as an empty number to fill in. */
function idleDraft(idleMinutes: number): SandboxPeriodDraft {
  const draft = sandboxPeriodDraft(idleMinutes);
  return draft.unit === "never" ? { value: "", unit: "minutes" } : draft;
}

function formOf(
  shape: StageShape,
  name: string,
  provider: SandboxCatalogueProvider,
): ShapeForm {
  const size = stageQuotedSize(provider, shape)?.shape;
  return {
    name,
    os: shape.os,
    cpus: String(size?.cpus ?? shape.cpus),
    memoryGb: String((size?.memoryMb ?? shape.memoryMb) / MB_PER_GIB),
    diskGb: size === undefined ? "" : String(size.diskMb / MB_PER_GIB),
    growingDiskGb: "",
    region: shape.region,
    programs: programDraft(shape.keepProgramsMinutes),
    idle: idleDraft(shape.idleMinutes),
    resting: sandboxPeriodDraft(shape.destroyAfterRestingMinutes),
  };
}

/** The size fields of a listed shape. */
function rungFields(
  rung: SandboxShapeRung,
): Pick<ShapeForm, "cpus" | "memoryGb" | "diskGb"> {
  return {
    cpus: String(rung.cpus),
    memoryGb: String(rung.memoryMb / MB_PER_GIB),
    diskGb: String(rung.diskMb / MB_PER_GIB),
  };
}

function diskProblem(bounds: SandboxCatalogueProvider["shape"]): string {
  return diskOutOfRangeLine(
    bounds.diskMinMb / MB_PER_GIB,
    bounds.diskMaxMb / MB_PER_GIB,
  );
}

/**
 * The form's disk in MB, or why it is outside the provider's bounds. A blank
 * field reads as 0, which every catalogue's positive minimum refuses.
 */
function diskOfForm(
  diskGbInput: string,
  provider: SandboxCatalogueProvider,
): { readonly diskMb: number } | { readonly problem: string } {
  const diskGb = Number(diskGbInput);
  const diskMb = diskGb * MB_PER_GIB;
  if (
    !Number.isInteger(diskGb) ||
    diskMb < provider.shape.diskMinMb ||
    diskMb > provider.shape.diskMaxMb
  ) {
    return { problem: diskProblem(provider.shape) };
  }
  return { diskMb };
}

function rungKey(rung: SandboxShapeRung): string {
  const kind = rung.grows === undefined ? "fixed" : "growing";
  return `${rung.cpus}:${rung.memoryMb}:${rung.diskMb}:${kind}`;
}

interface FormSizeOption {
  readonly rung: SandboxShapeRung;
  readonly diskGb: string;
}

/** Only offer sizes their proposed disk can actually select. */
function selectableFormSizes(
  provider: SandboxCatalogueProvider,
  shapes: readonly SandboxShapeRung[],
  selected: SandboxShapeRung | null,
  growingDiskGb: string,
): readonly FormSizeOption[] {
  // An active growing input keeps its draft disk while it is invalid.
  const useGrowingDisk =
    selected?.grows !== undefined ||
    "diskMb" in diskOfForm(growingDiskGb, provider);
  const growingDiskMb = Number(growingDiskGb) * MB_PER_GIB;
  // A duplicate listed geometry can still offer a distinct resized request.
  const candidates = new Set([...selectableStageRungs(shapes), ...shapes]);
  const options: FormSizeOption[] = [];
  for (const rung of candidates) {
    if (
      rung.grows !== undefined &&
      useGrowingDisk &&
      stageRungForSize(shapes, { ...rung, diskMb: growingDiskMb }) === rung
    ) {
      options.push({ rung, diskGb: growingDiskGb });
    } else if (stageRungForSize(shapes, rung) === rung) {
      options.push({ rung, diskGb: String(rung.diskMb / MB_PER_GIB) });
    }
  }
  return options;
}

function resolveRung(
  form: ShapeForm,
  shapes: readonly SandboxShapeRung[],
): {
  readonly rung: SandboxShapeRung | null;
  readonly value: string;
  readonly grows: boolean;
} {
  const rung = stageRungForSize(shapes, {
    cpus: Number(form.cpus),
    memoryMb: Math.round(Number(form.memoryGb) * MB_PER_GIB),
    diskMb: Number(form.diskGb) * MB_PER_GIB,
  });
  return {
    rung,
    value: rung === null ? "" : rungKey(rung),
    grows: rung?.grows !== undefined,
  };
}

type FormSize = Pick<StageShape, "cpus" | "memoryMb" | "diskMb">;

/** Why each value is refused, for the line under its own field. */
interface SizeProblems {
  readonly size: string | null;
  readonly cpus: string | null;
  readonly memory: string | null;
  readonly disk: string | null;
}

/** The form's size, `null` while one of its values is refused. */
interface SizeReading {
  readonly size: FormSize | null;
  readonly problems: SizeProblems;
}

const NO_SIZE_PROBLEMS: SizeProblems = {
  size: null,
  cpus: null,
  memory: null,
  disk: null,
};

/** The size of a provider that lists its sizes: the picked rung's. */
function listedSizeOfForm(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
  rung: SandboxShapeRung | null,
): SizeReading {
  if (rung === null) {
    return {
      size: null,
      problems: { ...NO_SIZE_PROBLEMS, size: "Pick a size." },
    };
  }
  const { cpus, memoryMb } = rung;
  if (rung.grows === undefined) {
    return {
      size: { cpus, memoryMb, diskMb: rung.diskMb },
      problems: NO_SIZE_PROBLEMS,
    };
  }
  const disk = diskOfForm(form.diskGb, provider);
  return "problem" in disk
    ? { size: null, problems: { ...NO_SIZE_PROBLEMS, disk: disk.problem } }
    : {
        size: { cpus, memoryMb, diskMb: disk.diskMb },
        problems: NO_SIZE_PROBLEMS,
      };
}

/**
 * A free-form request within the provider's bounds. CPU and memory are
 * rounded here; disk remains a request whose allocated geometry is read
 * through `stageQuotedSize` by pricing and readiness.
 */
function freeSizeOfForm(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
): SizeReading {
  const bounds = provider.shape;
  const requested = {
    cpus: Number(form.cpus),
    memoryMb: Math.round(Number(form.memoryGb) * MB_PER_GIB),
  };
  // One sentence for the pair: about the vCPU when that is out of bounds,
  // else about the memory.
  const problem = sandboxShapeProblem(bounds, requested);
  const cpusOffered =
    requested.cpus >= bounds.cpuMin && requested.cpus <= bounds.cpuMax;
  const diskMb = Math.round(Number(form.diskGb) * MB_PER_GIB);
  const diskOffered = diskMb >= bounds.diskMinMb && diskMb <= bounds.diskMaxMb;
  const problems: SizeProblems = {
    size: null,
    cpus: cpusOffered ? null : problem,
    memory: cpusOffered ? problem : null,
    disk: diskOffered ? null : diskProblem(bounds),
  };
  if (problem !== null || !diskOffered) return { size: null, problems };
  const rounded = roundSandboxShape(bounds, requested);
  return {
    size: {
      cpus: rounded.cpus,
      memoryMb: rounded.memoryMb,
      diskMb: diskMb === bounds.diskDefaultMb ? null : diskMb,
    },
    problems,
  };
}

/** The form's shape, `null` while any value is refused, and its size's refusals. */
function readForm(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
  maximum: number | undefined,
): { readonly shape: StageShape | null; readonly problems: SizeProblems } {
  const { size, problems } =
    provider.shapes === null
      ? freeSizeOfForm(form, provider)
      : listedSizeOfForm(
          form,
          provider,
          resolveRung(form, provider.shapes).rung,
        );
  const idleMinutes = sandboxPeriodMinutes(form.idle);
  const minutes = sandboxPeriodMinutes(form.programs);
  const offered =
    (maximum === undefined ||
      programRefusal(form.programs, maximum) === null) &&
    size !== null &&
    idleMinutes !== null &&
    sandboxPeriodRefusal("idle", form.idle) === null &&
    sandboxPeriodRefusal("resting", form.resting) === null;
  return {
    shape: offered
      ? {
          os: form.os,
          ...size,
          region: form.region,
          idleMinutes,
          destroyAfterRestingMinutes: sandboxPeriodMinutes(form.resting),
          ...(maximum === undefined || minutes === null
            ? {}
            : { keepProgramsMinutes: minutes }),
        }
      : null,
    problems,
  };
}

function shapeSheetProvider(
  catalogue: SandboxCatalogue,
  initialShape: StageShape,
  os: SandboxOs,
): SandboxCatalogueProvider | null {
  const initial =
    os === initialShape.os
      ? stageProviderForShape(catalogue, initialShape)
      : null;
  return initial ?? stageProviderFor(catalogue, os);
}

/**
 * The shape with its disk named. A `null` disk is the catalogue's default,
 * which a refresh can change while the dialog is open.
 */
function withNamedDisk(
  shape: StageShape,
  provider: SandboxCatalogueProvider,
): StageShape {
  const quoted = stageQuotedSize(provider, shape);
  return quoted === null ? shape : { ...shape, diskMb: quoted.shape.diskMb };
}

/** The form's shape with its disk named, `null` while any value is refused. */
function offeredShapeOfForm(
  form: ShapeForm,
  provider: SandboxCatalogueProvider,
): StageShape | null {
  const { shape } = readForm(form, provider, undefined);
  return shape === null ? null : withNamedDisk(shape, provider);
}

/** The form, and the last shape it had while no value was refused. */
interface SheetState {
  readonly form: ShapeForm;
  readonly offeredShape: StageShape;
}

function ShapeSheetForm(props: {
  readonly catalogue: SandboxCatalogue;
  readonly initialShape: StageShape;
  readonly initialName: string;
  /** Who was chosen to pay for the staged one; `null` for no choice. */
  readonly initialAccount: AccountContext | null;
  /** The account the Traycer chat it is for names, which pays by default. */
  readonly chatAccount: AccountContext | null;
  readonly configuration: StageConfiguration;
  readonly context: ShapeSheetContext;
  readonly onCancel: () => void;
  readonly onUseShape: (
    shape: StageShape,
    name: string,
    wakeString: string | null,
    account: AccountContext | null,
  ) => void;
}): ReactNode {
  const { catalogue, initialShape, configuration } = props;
  const ids = useId();
  const user = useAuthUser().data ?? null;
  useRefreshPickerBalances();
  const teamBalanceMc = useTeamBundleBalances();
  const payer = useSheetPayer(configuration, props);
  const [{ form, offeredShape }, setState] = useState<SheetState>(() => {
    const opening =
      shapeSheetProvider(catalogue, initialShape, initialShape.os) ??
      catalogue.providers[0];
    return {
      form: formOf(initialShape, stagedSandboxName(props.initialName), opening),
      offeredShape: withNamedDisk(initialShape, opening),
    };
  });
  const [sizeCommitted, setSizeCommitted] = useState(true);
  const offer = useBuyingOffer();
  const provider = shapeSheetProvider(catalogue, initialShape, form.os);
  if (provider === null) {
    return (
      <DialogDescription>
        That operating system isn&apos;t offered yet.
      </DialogDescription>
    );
  }
  const change = (
    fields: Partial<ShapeForm>,
    nextProvider: SandboxCatalogueProvider,
  ) =>
    setState((current) => {
      const next = { ...current.form, ...fields };
      return {
        form: next,
        // The form being left may have become valid by a refresh, not an edit.
        offeredShape:
          offeredShapeOfForm(next, nextProvider) ??
          offeredShapeOfForm(current.form, provider) ??
          current.offeredShape,
      };
    });
  const edit = (fields: Partial<ShapeForm>) => change(fields, provider);
  const editSize = (fields: Partial<ShapeForm>) => {
    setSizeCommitted(false);
    edit(fields);
  };
  const commitSize = () => setSizeCommitted(true);
  const maximum =
    form.os === "linux" ? catalogue.keepProgramsMaxMinutes : undefined;
  const { shape, problems } = readForm(form, provider, maximum);
  const wake = wakeString(provider.suspendFidelity);
  const price = stagePrice(catalogue, shape ?? offeredShape);
  const { credits } = payer;
  const balance = stageBalanceMc(user, configuration, credits, teamBalanceMc);
  const needsCredits = stageNeedsCredits(balance, price);
  const cost = priceClause({
    credits,
    price,
    needsCredits,
    shortfallMc: shownShortfallMc(
      stageCreditShortfallMc(balance, price),
      offer,
    ),
  });
  const disclosures = shapeDisclosures(configuration, props.context);
  const readiness = (
    <SizeReadiness
      configuration={configuration}
      shape={sizeCommitted ? shape : null}
    />
  );
  return (
    <form
      noValidate
      className="flex min-h-0 min-w-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (shape === null || payer.lost) return;
        props.onUseShape(
          shape,
          stagedSandboxName(form.name),
          wake,
          payer.chosen,
        );
      }}
    >
      <div className={cn(ROWS_CLASS, disclosures.length > 0 && "-mt-3")}>
        {disclosures.length === 0 ? null : (
          <div className="col-span-full flex flex-col gap-1 pb-1">
            {disclosures.map((text) => (
              <p
                key={text}
                className="text-ui-sm leading-relaxed text-muted-foreground"
              >
                {text}
              </p>
            ))}
          </div>
        )}
        <ShapeRow
          id={`${ids}-name`}
          label="Name"
          field
          refusal={null}
          hint={null}
        >
          <Input
            id={`${ids}-name`}
            value={form.name}
            maxLength={NAME_MAX_LENGTH}
            data-testid="sandbox-shape-sheet-name"
            onChange={(event) => edit({ name: event.target.value })}
          />
        </ShapeRow>
        {configuration.kind === "team" ? null : (
          <PayerRow id={`${ids}-payer`} payer={payer} />
        )}
        <SystemRow
          id={`${ids}-os`}
          offered={offeredOses(catalogue)}
          value={form.os}
          onChange={(os) => {
            const next = shapeSheetProvider(catalogue, initialShape, os);
            if (next === null) return;
            const rung = defaultShapeRung(next);
            setSizeCommitted(true);
            change(
              {
                os,
                region: next.regions[0].id,
                growingDiskGb: "",
                ...(rung === null
                  ? { diskGb: String(next.shape.diskDefaultMb / MB_PER_GIB) }
                  : rungFields(rung)),
              },
              next,
            );
          }}
        />
        <RegionRow
          id={`${ids}-region`}
          provider={provider}
          value={form.region}
          onChange={(region) => {
            setSizeCommitted(true);
            edit({ region });
          }}
        />
        {provider.shapes === null ? (
          <FreeSizeRows
            id={ids}
            bounds={provider.shape}
            form={form}
            problems={problems}
            readiness={readiness}
            onEdit={editSize}
            onCommit={commitSize}
          />
        ) : (
          <ListedSizeRows
            id={ids}
            catalogue={catalogue}
            provider={provider}
            shapes={provider.shapes}
            form={form}
            sizeCommitted={sizeCommitted}
            problems={problems}
            readiness={readiness}
            onPick={(fields) => {
              setSizeCommitted(true);
              edit(fields);
            }}
            onEdit={editSize}
            onCommit={commitSize}
          />
        )}
        <Separator className="col-span-full my-1" />
        <ShapePeriods
          ids={ids}
          form={form}
          maximum={maximum}
          wake={wake}
          edit={edit}
        />
      </div>
      <div className="flex shrink-0 flex-col gap-3 pb-4">
        <div
          className="flex flex-col gap-2"
          data-testid="sandbox-shape-sheet-price"
        >
          <CostStrip
            price={price}
            stale={shape === null}
            paidFrom={paidFromLabel(credits)}
          />
          {needsCredits || price === null ? (
            <p
              className={cn(
                "flex flex-wrap items-baseline gap-x-1.5 text-ui-xs",
                needsCredits
                  ? "text-warning-foreground"
                  : "text-muted-foreground",
              )}
            >
              <span>{cost}</span>
              {needsCredits ? (
                <AddCreditsLink
                  configuration={configuration}
                  testId="sandbox-shape-sheet-add-credits"
                />
              ) : null}
            </p>
          ) : null}
        </div>
        <DialogDescription asChild>
          <div>
            <p className="text-ui-xs">{SHAPE_SHEET_NOTE}</p>
          </div>
        </DialogDescription>
      </div>
      <DialogFooter className="max-sm:grid max-sm:grid-cols-2 max-[28rem]:rounded-b-none max-[28rem]:pb-safe-bottom-gutter">
        <Button
          type="button"
          variant="ghost"
          className="max-sm:min-h-11"
          onClick={props.onCancel}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          className="max-sm:min-h-11"
          disabled={shape === null || payer.lost}
          data-testid="sandbox-shape-sheet-use"
        >
          {USE_THESE_SETTINGS}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface SheetPayer {
  /** The account the choice shows. */
  readonly account: AccountContext;
  /** Whose credits that is; `null` for a team the app cannot name. */
  readonly credits: StageConfiguration | null;
  /** The person's choice, or `null` while they leave the default. */
  readonly chosen: AccountContext | null;
  /** The person chose a team they are no longer in, so they choose again. */
  readonly lost: boolean;
  readonly choose: (account: AccountContext) => void;
}

function useSheetPayer(
  configuration: StageConfiguration,
  {
    initialAccount,
    chatAccount,
  }: {
    readonly initialAccount: AccountContext | null;
    readonly chatAccount: AccountContext | null;
  },
): SheetPayer {
  const next = useDefaultTraycerAccount();
  const accountCredits = useAccountCredits(chatAccount);
  const teams = useAuthStore((state) => state.shareableTeams);
  const [chosen, choose] = useState(initialAccount);
  return {
    account: chosen ?? chatAccount ?? next,
    credits: accountCredits(configuration, chosen),
    chosen,
    lost:
      configuration.kind !== "team" &&
      chosen !== null &&
      creditsOfAccount(chosen, teams) === null,
    choose,
  };
}

/** Who pays for a sandbox of the person's own: them, or a team they are in. */
function PayerRow(props: {
  readonly id: string;
  readonly payer: SheetPayer;
}): ReactNode {
  const { account, credits, lost, choose } = props.payer;
  const teams = useAuthStore((state) => state.shareableTeams);
  const offersChoice = teams.length > 0 || lost;
  const payerName =
    credits === null ? TEAM_ACCOUNT_UNAVAILABLE : configurationLabel(credits);
  return (
    <ShapeRow
      id={props.id}
      label="Paid by"
      field={offersChoice}
      refusal={lost ? CHOOSE_ANOTHER_ACCOUNT_HINT : null}
      hint={null}
    >
      {!offersChoice ? (
        <p className="flex items-center text-ui-sm wrap-anywhere sm:min-h-8">
          {payerName}
        </p>
      ) : (
        <Select
          value={credits === null ? "" : payerChoiceValue(account)}
          onValueChange={(value) => {
            // Radix's hidden select reports "" while its options change.
            if (value !== "") choose(payerOfChoice(value));
          }}
        >
          <SelectTrigger
            id={props.id}
            className="w-full"
            aria-invalid={lost || undefined}
            aria-describedby={lost ? refusalId(props.id) : undefined}
          >
            <SelectValue placeholder={payerName} />
          </SelectTrigger>
          <SelectContent align="end">
            <SelectItem value={payerChoiceValue({ type: "PERSONAL" })}>
              {configurationLabel({ kind: "personal" })}
            </SelectItem>
            {teams.map((team) => (
              <SelectItem key={team.teamId} value={team.teamId}>
                {team.slug}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </ShapeRow>
  );
}

/**
 * One grid for every row, so the labels share a column as wide as the longest
 * and the controls share both edges. It scrolls over the cost and the buttons,
 * fading over its own bottom padding: rows under the edge read as more to
 * scroll to, and the last row is never faded. The fade is taller than the gap
 * between two rows when narrow, so it always falls on one. Too short a phone
 * for a few rows scrolls the whole dialog instead.
 */
const ROWS_CLASS = cn(
  "-mx-1 -mt-1 grid min-h-0 grid-cols-1 gap-3 overflow-y-auto px-1 pt-1 max-sm:min-h-32 sm:grid-cols-[auto_minmax(0,1fr)]",
  "scroll-pb-(--rows-fade) pb-(--rows-fade) [--rows-fade:1rem] max-sm:[--rows-fade:1.75rem]",
  "[-webkit-mask-image:linear-gradient(to_bottom,black_calc(100%-var(--rows-fade)),transparent)] [mask-image:linear-gradient(to_bottom,black_calc(100%-var(--rows-fade)),transparent)]",
  "max-sm:**:data-[slot=button]:min-h-11 max-sm:**:data-[slot=input]:min-h-11 max-sm:**:data-[slot=select-trigger]:min-h-11",
);

function labelId(id: string): string {
  return `${id}-label`;
}

function refusalId(id: string): string {
  return `${id}-refusal`;
}

/** One setting: its label left, its control right, stacked when narrow. */
function ShapeRow(props: {
  readonly id: string;
  readonly label: string;
  /** Whether `id` is one field the label can name, or a group of them. */
  readonly field: boolean;
  readonly refusal: string | null;
  readonly hint: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="col-span-full grid grid-cols-subgrid items-start gap-y-1">
      <Label
        id={labelId(props.id)}
        htmlFor={props.field ? props.id : undefined}
        className="min-h-5 sm:min-h-8"
      >
        {props.label}
      </Label>
      <div className="flex min-w-0 flex-col gap-1">
        {props.children}
        {props.refusal === null ? null : (
          <p
            id={refusalId(props.id)}
            role="alert"
            className="text-ui-xs text-destructive"
          >
            {props.refusal}
          </p>
        )}
        {props.hint}
      </div>
    </div>
  );
}

function RowHint(props: { readonly children: ReactNode }): ReactNode {
  return <p className="text-ui-xs text-muted-foreground">{props.children}</p>;
}

function SystemRow(props: {
  readonly id: string;
  readonly offered: readonly SandboxOs[];
  readonly value: SandboxOs;
  readonly onChange: (os: SandboxOs) => void;
}): ReactNode {
  return (
    <ShapeRow
      id={props.id}
      label="System"
      field={false}
      refusal={null}
      hint={
        props.value === "windows" ? (
          <RowHint>{NO_DESKTOP_ON_WINDOWS}</RowHint>
        ) : null
      }
    >
      {props.offered.length === 1 ? (
        <p className="flex items-center text-ui-sm sm:min-h-8">
          {sandboxOsLabel(props.value)}
        </p>
      ) : (
        <ButtonGroup
          aria-labelledby={labelId(props.id)}
          frame="shared"
          className="h-8 w-full max-sm:h-auto"
        >
          {props.offered.map((os) => (
            <Button
              key={os}
              type="button"
              variant="muted"
              className="h-full basis-0"
              aria-pressed={os === props.value}
              onClick={() => {
                if (os !== props.value) props.onChange(os);
              }}
            >
              {sandboxOsLabel(os)}
            </Button>
          ))}
        </ButtonGroup>
      )}
    </ShapeRow>
  );
}

function RegionRow(props: {
  readonly id: string;
  readonly provider: SandboxCatalogueProvider;
  readonly value: string;
  readonly onChange: (region: string) => void;
}): ReactNode {
  const { regions } = props.provider;
  return (
    <ShapeRow id={props.id} label="Region" field refusal={null} hint={null}>
      <Select
        value={props.value}
        onValueChange={(value) => {
          // The system switch replaces the regions in the same render as the
          // value; Radix's hidden select reads the new value before its option
          // exists and reports "". Only an offered value is a pick.
          if (regions.some((region) => region.id === value)) {
            props.onChange(value);
          }
        }}
      >
        <SelectTrigger id={props.id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {regions.map((region) => (
            <SelectItem key={region.id} value={region.id}>
              {region.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ShapeRow>
  );
}

function ListedSizeRows(props: {
  readonly id: string;
  readonly catalogue: SandboxCatalogue;
  readonly provider: SandboxCatalogueProvider;
  readonly shapes: readonly SandboxShapeRung[];
  readonly form: ShapeForm;
  readonly sizeCommitted: boolean;
  readonly problems: SizeProblems;
  readonly readiness: ReactNode;
  readonly onPick: (fields: Partial<ShapeForm>) => void;
  readonly onEdit: (fields: Partial<ShapeForm>) => void;
  readonly onCommit: () => void;
}): ReactNode {
  const { catalogue, provider, shapes, form, problems } = props;
  const sizeId = `${props.id}-size`;
  const { rung: selected, value, grows } = resolveRung(form, shapes);
  const options = selectableFormSizes(
    provider,
    shapes,
    selected,
    grows ? form.diskGb : form.growingDiskGb,
  );
  const growth = selected === null ? null : rungGrowth(selected);
  // A partial disk value can name a fixed rung before the edit ends.
  const diskLocked = !grows && props.sizeCommitted;
  return (
    <>
      <ShapeRow
        id={sizeId}
        label="Size"
        field
        refusal={problems.size}
        hint={
          <>
            {growth === null ? null : <RowHint>{growth}</RowHint>}
            {props.readiness}
          </>
        }
      >
        <Select
          value={value}
          onValueChange={(picked) => {
            // As for the region: only an offered value is a pick.
            const option = options.find(({ rung }) => rungKey(rung) === picked);
            if (option === undefined) return;
            const { rung, diskGb } = option;
            props.onPick({
              ...rungFields(rung),
              diskGb,
              ...(rung.grows === undefined && grows
                ? { growingDiskGb: form.diskGb }
                : {}),
            });
          }}
        >
          <SelectTrigger
            id={sizeId}
            className="w-full"
            aria-invalid={problems.size !== null}
            aria-describedby={
              problems.size === null ? undefined : refusalId(sizeId)
            }
          >
            <SelectValue>
              {selected === null
                ? null
                : sandboxShapeLabel(selected.cpus, selected.memoryMb)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="end">
            {options.map(({ rung, diskGb }) => (
              <SandboxSizeOption
                key={rungKey(rung)}
                value={rungKey(rung)}
                catalogue={catalogue}
                // Priced in the form's region, at the disk picking it will use.
                size={{
                  os: form.os,
                  region: form.region,
                  cpus: rung.cpus,
                  memoryMb: rung.memoryMb,
                  diskMb: Number(diskGb) * MB_PER_GIB,
                }}
              />
            ))}
          </SelectContent>
        </Select>
      </ShapeRow>
      <NumberRow
        id={`${props.id}-disk`}
        label="Disk"
        unit="GB"
        value={form.diskGb}
        min={provider.shape.diskMinMb / MB_PER_GIB}
        max={provider.shape.diskMaxMb / MB_PER_GIB}
        step={1}
        disabled={diskLocked}
        refusal={problems.disk}
        hint={diskLocked ? <RowHint>{DISK_SET_BY_SIZE}</RowHint> : null}
        testId="sandbox-shape-sheet-disk"
        onChange={(diskGb) => props.onEdit({ diskGb })}
        onCommit={props.onCommit}
      />
    </>
  );
}

function FreeSizeRows(props: {
  readonly id: string;
  readonly bounds: SandboxCatalogueProvider["shape"];
  readonly form: ShapeForm;
  readonly problems: SizeProblems;
  readonly readiness: ReactNode;
  readonly onEdit: (fields: Partial<ShapeForm>) => void;
  readonly onCommit: () => void;
}): ReactNode {
  const { bounds, form, problems, onEdit, onCommit } = props;
  return (
    <>
      <NumberRow
        id={`${props.id}-cpus`}
        label="vCPU"
        unit={null}
        value={form.cpus}
        min={bounds.cpuMin}
        max={bounds.cpuMax}
        step={bounds.cpuStep}
        disabled={false}
        refusal={problems.cpus}
        hint={null}
        testId="sandbox-shape-sheet-cpus"
        onChange={(cpus) => onEdit({ cpus })}
        onCommit={onCommit}
      />
      <NumberRow
        id={`${props.id}-memory`}
        label="Memory"
        unit="GB"
        value={form.memoryGb}
        min={bounds.memoryMinMb / MB_PER_GIB}
        max={bounds.memoryMaxMb / MB_PER_GIB}
        step={bounds.memoryStepMb / MB_PER_GIB}
        disabled={false}
        refusal={problems.memory}
        hint={null}
        testId="sandbox-shape-sheet-memory"
        onChange={(memoryGb) => onEdit({ memoryGb })}
        onCommit={onCommit}
      />
      <NumberRow
        id={`${props.id}-disk`}
        label="Disk"
        unit="GB"
        value={form.diskGb}
        min={bounds.diskMinMb / MB_PER_GIB}
        max={bounds.diskMaxMb / MB_PER_GIB}
        step={1}
        disabled={false}
        refusal={problems.disk}
        hint={props.readiness}
        testId="sandbox-shape-sheet-disk"
        onChange={(diskGb) => onEdit({ diskGb })}
        onCommit={onCommit}
      />
    </>
  );
}

/** The size's startup time, as the server says it. */
function SizeReadiness(props: {
  readonly configuration: StageConfiguration;
  readonly shape: StageShape | null;
}): ReactNode {
  const readiness = useSandboxGetReadiness(props.configuration, props.shape);
  const line =
    readiness.isSuccess && !readiness.isFetching ? readiness.data : null;
  return line === null ? null : (
    <div data-testid="sandbox-shape-sheet-readiness">
      <RowHint>{line}</RowHint>
    </div>
  );
}

/** `Grows to 16 vCPU · 64 GB`; `null` for a size that stays as it starts. */
function rungGrowth(rung: SandboxShapeRung): string | null {
  const growth = sandboxGrowthLabel(
    rung.cpus,
    rung.memoryMb,
    rung.grows ?? null,
  );
  return growth === null ? null : sentenceCase(growth);
}

function NumberRow(props: {
  readonly id: string;
  readonly label: string;
  /** Shown inside the field, or `null` where the label says it. */
  readonly unit: string | null;
  readonly value: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly disabled: boolean;
  readonly refusal: string | null;
  readonly hint: ReactNode;
  readonly testId: string;
  readonly onChange: (value: string) => void;
  readonly onCommit: () => void;
}): ReactNode {
  const { id, unit, refusal } = props;
  return (
    <ShapeRow
      id={id}
      label={props.label}
      field
      refusal={refusal}
      hint={props.hint}
    >
      <div className="relative">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          min={props.min}
          max={props.max}
          step={props.step}
          value={props.value}
          disabled={props.disabled}
          className={unit === null ? undefined : "pr-10"}
          aria-invalid={refusal !== null}
          aria-describedby={refusal === null ? undefined : refusalId(id)}
          data-testid={props.testId}
          onChange={(event) => props.onChange(event.target.value)}
          onBlur={props.onCommit}
          onKeyDown={(event) => {
            if (event.key === "Enter") props.onCommit();
          }}
        />
        {unit === null ? null : (
          <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-ui-sm text-muted-foreground">
            {unit}
          </span>
        )}
      </div>
    </ShapeRow>
  );
}

function ShapePeriods({
  ids,
  form,
  maximum,
  wake,
  edit,
}: {
  readonly ids: string;
  readonly form: ShapeForm;
  readonly maximum: number | undefined;
  readonly wake: string | null;
  readonly edit: (fields: Partial<ShapeForm>) => void;
}): ReactNode {
  return (
    <>
      <PeriodRow
        id={`${ids}-idle`}
        kind="idle"
        draft={form.idle}
        hint={
          maximum !== undefined || wake === null ? null : (
            <RowHint>{wake}</RowHint>
          )
        }
        onChange={(idle) => edit({ idle })}
      />
      {maximum === undefined ? null : (
        <PeriodRow
          id={`${ids}-programs`}
          kind="programs"
          draft={form.programs}
          programMaximum={maximum}
          hint={null}
          onChange={(programs) => edit({ programs })}
        />
      )}
      <PeriodRow
        id={`${ids}-resting`}
        kind="resting"
        draft={form.resting}
        hint={null}
        onChange={(resting) => edit({ resting })}
      />
      {maximum === undefined ? null : (
        <SleepNotice
          programs={form.programs}
          resting={form.resting}
          maximum={maximum}
        />
      )}
    </>
  );
}

function PeriodRow(props: {
  readonly id: string;
  readonly kind: SandboxPeriodKind;
  readonly programMaximum?: number;
  readonly draft: SandboxPeriodDraft;
  readonly hint: ReactNode;
  readonly onChange: (draft: SandboxPeriodDraft) => void;
}): ReactNode {
  const { id, kind } = props;
  return (
    <ShapeRow
      id={id}
      label={SANDBOX_PERIOD_LABEL[kind]}
      field
      // The control says why it is refused itself.
      refusal={null}
      hint={props.hint}
    >
      <SandboxPeriodInput
        id={id}
        kind={kind}
        draft={props.draft}
        programMaximum={props.programMaximum}
        disabled={false}
        testId={`sandbox-shape-sheet-${kind}`}
        onChange={props.onChange}
      />
    </ShapeRow>
  );
}

/** What the sandbox costs awake and asleep, and whose credits pay. */
function CostStrip(props: {
  /** `null` where this server prices no such shape. */
  readonly price: StagePrice | null;
  /** The price is the last offered shape's: a value is refused now. */
  readonly stale: boolean;
  readonly paidFrom: string;
}): ReactNode {
  const { price, stale } = props;
  return (
    <dl
      role="group"
      aria-label="What it costs"
      className="grid grid-cols-1 divide-y divide-border/60 rounded-lg border border-border/60 sm:grid-cols-3 sm:divide-x sm:divide-y-0"
    >
      <CostCell
        label="Awake"
        stale={stale}
        note={
          price !== null && awakePriceIsRange(price) ? "more as it grows" : null
        }
      >
        {price === null ? (
          NO_PRICE
        ) : (
          <HourlyPrice>
            {fromPrice(
              price,
              awakePriceDollars(price.awakeMcPerHour, price.offer),
            )}
          </HourlyPrice>
        )}
      </CostCell>
      <AsleepCell price={price} stale={stale} />
      <CostCell label="Paid from" stale={false} note={null}>
        {props.paidFrom}
      </CostCell>
    </dl>
  );
}

const NO_PRICE = "—";

/** A range whose ends read the same is shown as one price. */
function awakePriceIsRange(price: StagePrice): boolean {
  return (
    price.offer !== null &&
    formatSandboxDollars(price.offer.startAwakeMc) !==
      formatSandboxDollars(price.offer.ceilingAwakeMc)
  );
}

function fromPrice(price: StagePrice, dollars: string): string {
  return price.exact ? dollars : `from ${dollars}`;
}

/** One figure for suspended and stopped, or both where they read differently. */
function AsleepCell(props: {
  readonly price: StagePrice | null;
  readonly stale: boolean;
}): ReactNode {
  const { price, stale } = props;
  if (price === null) {
    return (
      <CostCell label="Asleep" stale={stale} note={null}>
        {NO_PRICE}
      </CostCell>
    );
  }
  const suspended = fromPrice(
    price,
    restingRateDollars(price.suspendedMcPerHour),
  );
  const stopped = fromPrice(price, restingRateDollars(price.stoppedMcPerHour));
  return suspended === stopped ? (
    <CostCell label="Asleep" stale={stale} note="suspended or stopped">
      <HourlyPrice>{suspended}</HourlyPrice>
    </CostCell>
  ) : (
    <CostCell label="Asleep" stale={stale} note={null}>
      <span className="text-ui-sm">
        <span className="sm:block">
          <HourlyPrice>{`Suspended ${suspended}`}</HourlyPrice>
        </span>
        <span className="sm:hidden"> · </span>
        <span className="sm:block">
          <HourlyPrice>{`Stopped ${stopped}`}</HourlyPrice>
        </span>
      </span>
    </CostCell>
  );
}

function HourlyPrice(props: { readonly children: string }): ReactNode {
  return (
    <>
      {props.children}
      <span className="text-ui-xs font-normal text-muted-foreground">/h</span>
    </>
  );
}

/** A cell of the strip; one line, without its note, when narrow. */
function CostCell(props: {
  readonly label: string;
  readonly stale: boolean;
  readonly note: string | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 px-3 py-2 sm:flex-col sm:items-stretch sm:justify-start sm:gap-0.5 sm:py-2.5">
      <dt className="shrink-0 text-ui-xs text-muted-foreground">
        {props.label}
      </dt>
      <dd
        className={cn(
          "min-w-0 text-ui-md font-semibold tabular-nums wrap-anywhere max-sm:text-end",
          props.stale && "text-muted-foreground",
        )}
      >
        {props.children}
      </dd>
      {props.note === null ? null : (
        <dd className="text-ui-xs text-muted-foreground max-sm:hidden">
          {props.note}
        </dd>
      )}
    </div>
  );
}

/** Every OS some creatable provider offers, in catalogue order. */
function offeredOses(catalogue: SandboxCatalogue): readonly SandboxOs[] {
  const seen: SandboxOs[] = [];
  for (const provider of catalogue.providers) {
    if (!provider.creatable || provider.regions.length === 0) continue;
    for (const os of provider.os) {
      if (!seen.includes(os)) seen.push(os);
    }
  }
  return seen;
}

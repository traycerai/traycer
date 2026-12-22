import type { HostRpcRegistry } from "@traycer/protocol/host";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  stageProviderForShape,
  stageQuotedSize,
} from "@traycer-clients/shared/sandboxes/sandbox-stage-shape";
import { usePersonalReviewEnvironment } from "@/hooks/sandboxes/use-personal-review-environment";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSandboxCreateWithReview } from "@/hooks/sandboxes/use-sandbox-create-mutation";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { pressSignIn } from "@/lib/auth/press-sign-in";
import { useHostBinding, getHostBindingSnapshot } from "@/lib/host/runtime";
import {
  preparePersonalCreate,
  type CreateReview,
} from "@/lib/sandboxes/personal-create-review";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  readStagedSandbox,
  stagedSandboxMoveInFlight,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";

// The same visible offer can belong to a replacement stage or host binding.
// Retire the entire review with either object, including its pending UI.
const reviewInstances = new WeakMap<object, number>();
let nextReviewInstance = 0;
function reviewInstance(value: object): number {
  const existing = reviewInstances.get(value);
  if (existing !== undefined) return existing;
  const id = ++nextReviewInstance;
  reviewInstances.set(value, id);
  return id;
}

interface Selection {
  readonly children: ReactNode;
  readonly surfaceKey: string;
  readonly stage: StagedSandbox;
  readonly owner: string;
  readonly quote: string;
}

function reviewable({ stage, quote }: Selection): boolean {
  return (
    stage.clientRequestId === null &&
    stage.phase === "staged" &&
    stage.target.kind === "new" &&
    stage.target.configuration.kind === "personal" &&
    stage.target.name.trim() !== "" &&
    quote.trim() !== "" &&
    !stage.sendTaken &&
    !stage.openTerminal &&
    stage.failure === null
  );
}
export function PersonalCreateReview(props: Selection) {
  const desktop = useWindowsBridge();
  if (!desktop || !reviewable(props)) return props.children;
  return <PersonalSelection {...props} />;
}
function PersonalSelection(props: Selection) {
  const binding = useHostBinding();
  const personal = usePersonalReviewEnvironment(props.owner);
  const catalogue = useSandboxCatalogue(true);
  if (personal.id === null)
    return (
      <>
        {props.children}
        {personal.status}
      </>
    );
  if (
    !binding ||
    !catalogue.data ||
    catalogue.isError ||
    props.stage.target.kind !== "new"
  )
    return props.children;
  const { shape } = props.stage.target;
  const provider = stageProviderForShape(catalogue.data, shape);
  if (!provider) return props.children;
  const quoted = stageQuotedSize(provider, shape);
  if (!quoted?.exact) return props.children;
  const key = JSON.stringify([
    reviewInstance(props.stage),
    reviewInstance(binding),
    personal.id,
    provider.provider,
    quoted.shape,
    props.surfaceKey,
    props.owner,
    props.stage.target,
    props.quote,
  ]);
  return (
    <ReviewSelection
      key={key}
      {...props}
      binding={binding}
      environment={personal.id}
      provider={provider.provider}
      allocation={quoted.shape}
    />
  );
}
function ReviewSelection(
  props: Selection & {
    readonly binding: HostRuntimeBinding<HostRpcRegistry>;
    readonly environment: string;
    readonly provider: string;
    readonly allocation: {
      readonly cpus: number;
      readonly memoryMb: number;
      readonly diskMb: number;
    };
  },
) {
  const [previous, setPrevious] = useState(0);
  const [review, setReview] = useState<CreateReview | null>(null);
  const [step, setStep] = useState<"idle" | "saving" | "held">("idle");
  const create = useSandboxCreateWithReview(review);
  const token = useRef<object | null>(null);
  const pressed = useRef(false);
  const { surfaceKey, stage, owner, binding } = props;
  useLayoutEffect(
    () => () => {
      token.current = null;
    },
    [stage, binding],
  );

  const target = stage.target;
  if (target.kind !== "new") return props.children;

  const prepare = async () => {
    if (token.current !== null) return;
    setStep("saving");
    const selection = {};
    token.current = selection;
    const origin = pressSignIn(binding.auth);
    const actor = () =>
      origin.isCurrent() &&
      signedInUserId(useAuthStore.getState()) === owner &&
      getHostBindingSnapshot()?.auth === binding.auth;
    const selected = () =>
      token.current === selection &&
      !stagedSandboxMoveInFlight(surfaceKey) &&
      readStagedSandbox(surfaceKey) === stage;
    const current = () => actor() && selected();
    try {
      const snapshot = await preparePersonalCreate(props, target, previous, {
        actor,
        selected,
      });
      if (current() && typeof snapshot === "number") {
        token.current = null;
        setPrevious(snapshot);
        setStep("idle");
      } else if (current() && typeof snapshot !== "number") setReview(snapshot);
      else if (token.current === selection) setStep("held");
    } catch {
      if (token.current === selection) setStep("held");
    }
  };
  if (step === "held")
    return <span role="alert">Check Sandboxes before starting another.</span>;
  if (!review)
    return (
      <>
        {previous === 0 && step === "idle" ? props.children : null}
        {previous > 0 ? (
          <span role="alert">
            You already requested a sandbox with these settings. Check Sandboxes
            first. Creating another may cost extra.
          </span>
        ) : null}
        <Button
          disabled={step === "saving"}
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void prepare()}
        >
          {step === "saving" ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {previous > 0 ? "Review a new purchase" : "Review a separate sandbox"}
        </Button>
      </>
    );
  const request = review.request;
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <span>
        Personal · {request.displayName} · {request.region} · {request.os}
      </span>
      <span>
        {props.allocation.cpus} vCPU · {props.allocation.memoryMb} MB RAM ·{" "}
        {props.allocation.diskMb} MB disk
      </span>
      <span>
        Idle {request.idleMinutes} min ·{" "}
        {request.destroyAfterRestingMinutes === 0
          ? "No automatic deletion"
          : "Delete after resting " +
            request.destroyAfterRestingMinutes +
            " min"}
      </span>

      <span className="wrap-anywhere">
        Request reference {review.reference}
      </span>
      {create.isError ? (
        <span role="alert">Check Sandboxes before starting another.</span>
      ) : null}
      {create.isSuccess ? (
        <span role="status">Accepted. Open it from Sandboxes.</span>
      ) : null}
      {create.isIdle || create.isPending ? (
        <>
          <span>
            Creates a separate sandbox using your Personal credits. Your draft
            stays here.
          </span>
          <Button
            type="button"
            size="sm"
            disabled={create.isPending}
            onClick={() => {
              if (pressed.current || !token.current) return;
              pressed.current = true;
              create.mutate({ request, teamName: null });
            }}
          >
            {create.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Create separately
          </Button>
        </>
      ) : null}
    </div>
  );
}

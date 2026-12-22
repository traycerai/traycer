import { providerApiKeyRefusal } from "@traycer/protocol/host/provider-api-key-issuer";
import { useId, useRef, type ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import { providerApiKeyPlaceholder } from "@/lib/providers/provider-api-key-placeholder";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useProvidersSetApiKey } from "@/hooks/providers/use-providers-set-api-key-mutation";
import { takeProviderApiKeyInput } from "@/hooks/providers/provider-api-key-input";
import { useProvidersClearApiKey } from "@/hooks/providers/use-providers-clear-api-key-mutation";
import { useOpenLink } from "@/lib/links/open-link";
import { envNamePlaceholder } from "./provider-env-name-placeholder";
import {
  usePersonalHostName,
  usePersonalHostState,
} from "@/components/settings/personal/personal-page-context";
import {
  deviceKeyCustodyLine,
  hostRunsPersonal,
  PROVIDER_KEY_CUSTODY_SENTENCE,
  providerKeyIsPersonalSecret,
  providerKeyEnvironmentName,
  recordKeyCustodyLine,
  type ProviderKeyPrincipal,
} from "@/lib/providers/provider-key-custody";
import { HowTraycerHandlesThis } from "@/components/settings/members/how-traycer-handles-this";
import { dataHandlingNoticeText } from "@/components/settings/members/data-handling-notice-text";

import { API_KEY_DASHBOARD_URL } from "./provider-api-key-dashboard";

type ProviderId = ProviderCliState["providerId"];

/** The configuration this page's host runs; `null` outside Personal (a Local row) or before it answers. */
function usePageHostPrincipal(): ProviderKeyPrincipal {
  const hostState = usePersonalHostState();
  return hostState?.kind === "ready" ? hostState.status.principal : null;
}

function apiKeyStatusLabel(apiKey: ProviderCliState["apiKey"]): string {
  if (!apiKey.configured) return "Not set";
  return apiKey.source === "stored" ? "Key set" : "From a shell variable";
}

/** Show the saved refusal until the person enters a replacement draft. */
function apiKeyRowRefusal(
  state: ProviderCliState,
  draft: string,
  draftRefusal: string | null,
): string | null {
  if (draft.trim().length > 0) return draftRefusal;
  if (state.apiKey.configured && state.auth.status === "unauthenticated") {
    return state.auth.detail;
  }
  return null;
}

// API-key-authenticated providers render a key field in addition to the binary picker.
//
// The draft is OWNED BY THE CALLER rather than held here. This section renders
// inside the `account` tab, and Radix unmounts an inactive `TabsContent` - so
// a locally-held draft would be destroyed by an ordinary tab switch, silently
// blanking a key the user had already pasted. `ProviderDetail` holds it
// instead: that survives tab switches and is still discarded on a provider
// switch, which remounts it by `key`.
export function ProviderApiKeySection({
  state,
  draft,
  onDraftChange,
  expectedEnvironmentId,
  environmentName,
}: {
  readonly state: ProviderCliState;
  readonly draft: string;
  readonly onDraftChange: (draft: string) => void;
  readonly expectedEnvironmentId: string | null;
  readonly environmentName: string | null;
}) {
  const inputId = useId();
  const sentApiKey = useRef<string | null>(null);
  const setApiKey = useProvidersSetApiKey(
    expectedEnvironmentId,
    () => takeProviderApiKeyInput(sentApiKey),
    () => {
      sentApiKey.current = null;
    },
  );
  const clearApiKey = useProvidersClearApiKey(expectedEnvironmentId);
  const openLink = useOpenLink();
  const principal = usePageHostPrincipal();
  const personalSecret = providerKeyIsPersonalSecret(
    state.providerId,
    principal,
  );
  const hostName = usePersonalHostName() ?? "this computer";

  if (!state.apiKey.supported) return null;

  const providerId = state.providerId;
  const dashboardUrl = API_KEY_DASHBOARD_URL[providerId];
  const keyRefusal = providerApiKeyRefusal(providerId, draft);
  const displayedRefusal = apiKeyRowRefusal(state, draft, keyRefusal);
  const saveDisabled =
    setApiKey.isPending || draft.trim().length === 0 || keyRefusal !== null;
  const onSave = (): void => {
    if (saveDisabled) return;
    sentApiKey.current = draft.trim();
    setApiKey.mutate({ providerId }, { onSuccess: () => onDraftChange("") });
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={inputId}
          className="text-ui-sm font-medium text-foreground"
        >
          API key
        </label>
        <span className="text-ui-xs text-muted-foreground">
          {apiKeyStatusLabel(state.apiKey)}
        </span>
      </div>
      {dashboardUrl === null ? null : (
        <button
          type="button"
          onClick={() => {
            void openLink(dashboardUrl, "docs", null);
          }}
          className="inline-flex w-fit items-center gap-1.5 text-ui-xs font-medium text-primary transition-colors hover:text-primary/80 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 rounded"
        >
          Create an API key
          <ExternalLink className="size-3" />
        </button>
      )}
      <div className="flex w-full flex-wrap items-center gap-2">
        <Input
          id={inputId}
          type="password"
          autoComplete="off"
          className="w-full min-w-0 flex-1 basis-48"
          placeholder={
            state.apiKey.source === "stored"
              ? "Replace stored key…"
              : providerApiKeyPlaceholder(providerId)
          }
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          disabled={setApiKey.isPending}
          aria-invalid={displayedRefusal !== null}
          aria-describedby={
            displayedRefusal === null ? undefined : `${inputId}-refusal`
          }
          onKeyDown={(e) => {
            if (e.key === "Enter") onSave();
          }}
          font="mono"
          size="sm"
        />
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={onSave}
            disabled={saveDisabled}
          >
            {setApiKey.isPending ? <MutedAgentSpinner /> : null}
            Save
          </Button>
          {state.apiKey.source === "stored" ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (!clearApiKey.isPending) clearApiKey.mutate({ providerId });
              }}
              disabled={clearApiKey.isPending}
            >
              {clearApiKey.isPending ? <MutedAgentSpinner /> : null}
              Clear
            </Button>
          ) : null}
        </div>
      </div>
      <p
        id={`${inputId}-refusal`}
        role="alert"
        hidden={displayedRefusal === null}
        className="text-ui-xs text-destructive"
      >
        {displayedRefusal}
      </p>
      <ApiKeySourceLines
        providerId={providerId}
        fromShell={state.apiKey.source === "env"}
        personalSecret={personalSecret}
        hostName={hostName}
        principal={principal}
        recordEnvironmentId={state.apiKey.recordEnvironmentId ?? null}
        environmentName={environmentName}
      />
    </div>
  );
}

/** Under the key field, where the key comes from and where a saved one is kept. */
function ApiKeySourceLines(props: {
  readonly providerId: ProviderId;
  readonly fromShell: boolean;
  readonly personalSecret: boolean;
  readonly hostName: string;
  readonly principal: ProviderKeyPrincipal;
  readonly recordEnvironmentId: string | null;
  readonly environmentName: string | null;
}): ReactNode {
  const { providerId, fromShell, personalSecret } = props;
  const envVar = envNamePlaceholder(providerId);
  let custody: ReactNode;
  if (props.recordEnvironmentId !== null) {
    custody = (
      <>
        <p className="max-w-[72ch] text-ui-xs text-muted-foreground">
          {recordKeyCustodyLine(
            providerId,
            props.environmentName ??
              providerKeyEnvironmentName(props.principal),
          )}
        </p>
        {personalSecret ? (
          <HowTraycerHandlesThis noticeText={dataHandlingNoticeText()} />
        ) : null}
      </>
    );
  } else if (personalSecret) {
    custody = (
      <>
        <p className="max-w-[72ch] text-ui-xs text-muted-foreground">
          {PROVIDER_KEY_CUSTODY_SENTENCE}
        </p>
        <HowTraycerHandlesThis noticeText={dataHandlingNoticeText()} />
      </>
    );
  } else {
    custody = (
      <p className="text-ui-xs text-muted-foreground">
        {deviceKeyCustodyLine(
          props.hostName,
          PROVIDER_DISPLAY_NAMES[providerId],
          envVar,
          hostRunsPersonal(props.principal),
        )}
      </p>
    );
  }
  return (
    <>
      {fromShell ? (
        <p className="text-ui-xs text-muted-foreground">
          {`Using ${envVar} from your shell. Save a key here to override it.`}
        </p>
      ) : null}
      {custody}
    </>
  );
}

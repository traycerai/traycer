import { useCallback, type ReactNode } from "react";
import { ENV_CREDENTIAL_AUTH_ERROR_CODE } from "@traycer/protocol/host/agent/gui/agent-runtime";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { ProviderUpdateAction } from "@/components/chat/segments/provider-update-action";
import { Button } from "@/components/ui/button";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/** What the person can fix on their side of a failed turn, by its code. */
export function FailureRemedies(props: {
  readonly code: string | null;
  readonly harnessId: GuiHarnessId | null;
}): ReactNode {
  const { code, harnessId } = props;
  return (
    <>
      {code === ENV_CREDENTIAL_AUTH_ERROR_CODE ? (
        <EnvCredentialSettingsAction harnessId={harnessId} />
      ) : null}
      <ProviderUpdateAction code={code} harnessId={harnessId} />
    </>
  );
}

/**
 * The remedy for an env-credential auth failure, next to the row that names it.
 *
 * The message says which variable authenticated the turn; this is where the user
 * goes to stop it. The destination is the provider's **Env** tab, where an
 * explicit "Unset" row for that variable drops it from the harness spawn without
 * touching the user's shell - the one fix that actually works, and the one no
 * amount of re-signing-in could substitute for.
 *
 * The deep link rides the existing providers-focus intent (the same mechanism
 * the re-auth banner and the "Add API key" CTA use), so this adds no navigation
 * plumbing of its own. Without a known harness the intent is skipped and the
 * user lands on the Providers section root rather than an arbitrary provider's
 * settings - a shorter trip to the right place beats a confident wrong one.
 */
function EnvCredentialSettingsAction({
  harnessId,
}: {
  readonly harnessId: GuiHarnessId | null;
}) {
  const { openSettings } = useSystemTabModalActions();
  const onClick = useCallback(() => {
    if (harnessId !== null) {
      const focus = useProvidersFocusStore.getState();
      focus.setFocusHarnessId(harnessId);
      focus.setFocusTab("env");
    }
    openSettings({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  }, [harnessId, openSettings]);
  return (
    <div className="mt-1 flex">
      <Button size="sm" variant="secondary" onClick={onClick}>
        Manage variables
      </Button>
    </div>
  );
}

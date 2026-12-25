import { createRoot } from "react-dom/client";
import { profile } from "@/components/chat/composer/__tests__/profile-rate-limit-fixtures";
import {
  ProfileDropdown,
  ProfileDropdownWithOpenHandle,
} from "@/components/providers/profile-dropdown";
import { resolveProfilePin } from "@/components/providers/provider-profile-model";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/lib/theme-applier";
import "@/index.css";

const profiles = [
  {
    ...profile({
      profileId: "work",
      kind: "managed",
      label: "Work account",
      rateLimitStatus: "unknown",
      rateLimitLimitedScopes: null,
      authenticated: true,
    }),
    presence: {
      kind: "revoking" as const,
      cause: "host-left-environment" as const,
    },
  },
];
const manyProfiles = Array.from({ length: 24 }, (_, index) =>
  profile({
    profileId: String(index),
    kind: "managed",
    label: "Account " + String(index + 1),
    rateLimitStatus: "ok",
    rateLimitLimitedScopes: null,
    authenticated: true,
  }),
);
const root = document.getElementById("root");
if (root === null) throw new Error("Missing root");
createRoot(root).render(
  <TooltipProvider>
    <div style={{ width: 192 }}>
      <ProfileDropdown
        providerLabel="Claude"
        profiles={profiles}
        pin={resolveProfilePin(profiles, [], "work")}
        unresolvedTriggerProfile={null}
        onSelectProfile={() => undefined}
        onCreateProfile={null}
        createProfileDisabled={false}
        createProfileDisabledReason={undefined}
        shortcutHintForIndex={() => null}
        profileEnablementPending={null}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={null}
        eligibilityControls={null}
        admissionByProfileId={null}
        showTerminalBadge={false}
        terminalComputerName={null}
        offersSignIns={false}
      />
    </div>
    <div className="w-full max-w-sm">
      <ProfileDropdownWithOpenHandle
        providerLabel="Codex"
        profiles={manyProfiles}
        pin={resolveProfilePin(manyProfiles, [], "0")}
        openHandle={null}
        unresolvedTriggerProfile={null}
        onSelectProfile={() => undefined}
        onManageProfiles={() => undefined}
        onSignInProfile={null}
        onCreateProfile={() => undefined}
        createProfileDisabled={false}
        createProfileDisabledReason={undefined}
        shortcutHintForIndex={() => null}
        profileEnablementPending={null}
        contentContainer={null}
        onCloseAutoFocus={null}
        usagePresentation={null}
        eligibilityControls={null}
        admissionByProfileId={null}
        showTerminalBadge={false}
        terminalComputerName={null}
        offersSignIns={false}
      />
    </div>
  </TooltipProvider>,
);

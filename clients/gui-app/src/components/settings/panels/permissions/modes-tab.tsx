/**
 * Docs: see ../../SETTINGS.md (Permissions ▸ Modes).
 * Update that file whenever this settings surface changes.
 */
import type { ReactNode } from "react";
import { SettingsGroup } from "@/components/settings/settings-group";
import { SettingsRow } from "@/components/settings/settings-row";
import { PermissionsPicker } from "@/components/home/pickers/permissions-picker";
import {
  PERMISSION_MODE_DETAILS,
  PERMISSION_OPTIONS,
  type SelectablePermissionOption,
} from "@/components/home/data/landing-options";
import {
  REMOVED_PERMISSION_MODES_NOTICE,
  useRemovedPermissionModesNotice,
} from "@/components/home/pickers/use-removed-permission-modes-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PERMISSIONS } from "@/components/settings/panels/permissions-settings.definitions";
import { trackSettingChanged } from "@/lib/analytics";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * The page's one app-scoped region: the mode a new conversation starts in, and
 * what each mode runs without asking.
 *
 * Deliberately NOT behind `HostScopeGate`. The default mode is one preference
 * for this app, not per machine, so it works with no host in scope at all.
 * Its control is captioned "This app only".
 */
export function ModesTab(): ReactNode {
  const defaultPermission = useSettingsStore((s) => s.defaultPermission);
  const setDefaultPermission = useSettingsStore((s) => s.setDefaultPermission);
  const picker = (
    <PermissionsPicker
      value={defaultPermission}
      disabled={false}
      onChange={(next) => {
        trackSettingChanged("permissions", "defaultPermission");
        setDefaultPermission(next);
      }}
      // No harness scope: the default is install-wide and every option
      // stays enabled. A provider that does not honour the chosen mode
      // narrows it in the composer, where a harness is selected.
      supportedPermissionModes={null}
      harnessLabel={null}
      // Install-wide and harness-agnostic, so there is no catalog to
      // union, no turn to be mid-way through, no one host whose judge
      // this row could name, and no negotiated catalog line to read.
      //
      // `hostKnowsAutoMode={null}` is the THIRD state: `null` means no
      // host is in scope, exactly as `supportedPermissionModes={null}`
      // means no harness is. `false` would claim "a machine was asked
      // and cannot spell `auto`", which gates the option off - and this
      // row has asked no machine anything. The composer clamps the
      // default per host at the point a host actually exists.
      catalogSupportedModes={null}
      hostKnowsAutoMode={null}
      turnActive={false}
      judgeBilling={null}
      closeFocus="trigger"
      interactive={false}
      // A Settings surface must not open Settings.
      onOpenPermissionSettings={null}
    />
  );
  const dismissRemovedModesNotice = useRemovedPermissionModesNotice({
    enabled: true,
    currentMode: null,
  });
  return (
    <div className="flex flex-col gap-5">
      {dismissRemovedModesNotice === null ? null : (
        <div
          className="flex flex-wrap items-center gap-3 rounded-lg border border-info/30 bg-info/10 px-4 py-3 text-ui-sm text-info-foreground"
          data-testid="removed-permission-modes-notice"
        >
          <p className="min-w-0 flex-1">{REMOVED_PERMISSION_MODES_NOTICE}</p>
          <Button variant="ghost" size="sm" onClick={dismissRemovedModesNotice}>
            Got it
          </Button>
        </div>
      )}
      <SettingsGroup
        group={PERMISSIONS.definitions.startingMode}
        showTitle={false}
        tone="default"
        dataTestId={undefined}
        fill={false}
      >
        <SettingsRow
          row={PERMISSIONS.definitions.defaultPermission}
          control={
            <div className="flex flex-col items-end gap-1">
              {picker}
              <span
                className="text-ui-xs text-muted-foreground"
                data-testid="permissions-default-permission-scope"
              >
                This app only
              </span>
            </div>
          }
        />
      </SettingsGroup>
      <ul
        aria-label={PERMISSIONS.definitions.modeCards.label}
        className="grid grid-cols-1 gap-3 sm:grid-cols-2"
      >
        {PERMISSION_OPTIONS.map((option) => (
          <PermissionModeCard key={option.id} option={option} />
        ))}
      </ul>
    </div>
  );
}

function PermissionModeCard(props: {
  readonly option: SelectablePermissionOption;
}): ReactNode {
  const { option } = props;
  const Icon = option.icon;
  const details = PERMISSION_MODE_DETAILS[option.id];
  return (
    <li
      className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-border/60 bg-card/40 px-4 py-3"
      data-testid={`permission-mode-card-${option.id}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 font-medium text-foreground">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate">{option.label}</span>
        {option.id === "auto" ? (
          <Badge variant="muted" size="xs">
            Experimental
          </Badge>
        ) : null}
      </div>
      <p className="text-ui-sm text-muted-foreground">{option.description}</p>
      <ul
        aria-label={`${option.label} runs without asking`}
        className="list-disc space-y-0.5 pl-5 text-ui-sm text-foreground"
      >
        {details.runsWithoutAsking.map((item) => (
          <li key={item.text}>
            {item.text}
            {item.exception === null ? null : (
              <span className="text-muted-foreground"> ({item.exception})</span>
            )}
          </li>
        ))}
      </ul>
      {option.id === "auto" ? (
        <p className="mt-1.5 border-t border-border/60 pt-2.5 text-ui-sm text-muted-foreground">
          Auto mode is experimental. We’re still improving its reliability and
          speed.
        </p>
      ) : null}
    </li>
  );
}

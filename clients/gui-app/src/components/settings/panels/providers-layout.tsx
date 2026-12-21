import { useState, type ReactNode } from "react";
import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { providerIdToGuiHarnessId } from "@/lib/provider-ordering";
import { ArrowLeft } from "lucide-react";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useProviderSectionLayout } from "./use-provider-section-layout";
import { ProviderSectionSelect } from "./provider-section-select";
import type { ProviderTabKey } from "./provider-settings-tabs";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  SettingsDetailHeader,
  SettingsMasterDetail,
  SettingsMasterSelect,
} from "@/components/settings/settings-master-detail";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { ProviderRailControls } from "./provider-rail-controls";
import {
  DEFAULT_PROVIDER_RAIL_VIEW,
  filterProviderRail,
  type ProviderRailView,
} from "./provider-rail-filter";

// Wire ids (`providerSettingsTabSchema`) are NOT display strings: they ride
// `supportedTabs`, which a released client decodes through a single
// `.catch(DEFAULT_PROVIDER_NATIVE_CAPABILITIES)` on the whole
// `nativeCapabilities` object. An id this side renames that an older client
// cannot parse fails the enum and drops that ENTIRE object, silently taking
// MCP/Plugins/Skills with it. So every rename lands here, on the label, and
// never on the id.
const PROVIDER_TAB_LABELS: Record<ProviderTabKey, string> = {
  general: "CLI & Args",
  permissions: "Permissions",
  account: "Account",
  usage: "Profiles & Limits",
  env: "Env",
  mcp: "MCP",
  plugins: "Plugins",
  skills: "Skills",
  modelProviders: "Model Providers",
};

const PROVIDER_DESCRIPTIONS: Record<ProviderId, string> = {
  "claude-code": "Anthropic's Claude Code CLI.",
  codex: "OpenAI's Codex CLI.",
  opencode: "OpenCode CLI agent.",
  cursor: "Cursor's coding agent, signed in with your Cursor API key.",
  traycer:
    "Traycer's managed harness uses the selected OpenCode CLI binary. Turning it on or off changes this computer only.",
  openrouter:
    "OpenRouter - OpenAI-compatible gateway authenticated with your OpenRouter API key.",
  huggingface:
    "Hugging Face - OpenAI-compatible router authenticated with your Hugging Face token.",
  grok: "Grok agent - xAI's coding CLI via your SuperGrok / X subscription.",
  qwen: "Qwen Code CLI agent.",
  kiro: "Kiro agent - Kiro's coding CLI via login or KIRO_API_KEY.",
  droid:
    "Droid agent - Factory's coding CLI via your Factory account or API key.",
  kimi: "Kimi agent - MoonshotAI's coding CLI via your Kimi account.",
  copilot:
    "GitHub Copilot CLI agent via your active Copilot subscription or policy.",
  kilocode: "Kilo Code CLI agent via Kilo login or configured providers.",
  amp: "Amp agent - Ampcode's coding CLI via your Amp account or API key.",
  devin:
    "Devin agent - Cognition's coding CLI via Windsurf/Devin login or API key.",
  pi: "Pi agent - pi.dev coding agent via your configured model API key (BYOK).",
  hermes: "Hermes Agent - Nous Research's coding CLI via your Hermes account.",
  omp: "Oh My Pi - can1357's coding CLI via your linked provider subscriptions.",
  reasonix:
    "Reasonix - a coding CLI you point at your own model provider; keys live in Reasonix's own store, set up from its terminal wizard.",
  antigravity: "Antigravity agent via your Google account.",
  commandcode:
    "Command Code - a coding CLI via your Command Code account; install it yourself and sign in from a terminal.",
};

export function ProvidersShell(props: {
  readonly scopeControl?: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly headerAction: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const mobile = useIsMobileViewport();
  return (
    <SettingsPanelShell
      title={props.title}
      scopeControl={props.scopeControl}
      description={mobile ? undefined : props.description}
      // Desktop only, and this is the whole mobile scroll model. `fillHeight`
      // stretches the card to the settings scroll container and lets the active
      // pane own an internal scroll, which needs `min-h-0` at every level
      // between the two. A phone has one scroll container already, the
      // settings surface: without `fillHeight` the card is sized by its
      // contents and the surface scrolls the lot.
      fillHeight={!mobile}
      bodyClassName="has-[[data-settings-loading]]:border-transparent has-[[data-settings-loading]]:bg-transparent"
      headerAction={props.headerAction ?? undefined}
    >
      {props.children}
    </SettingsPanelShell>
  );
}

interface ProviderNavigationRow {
  readonly providerId: ProviderId;
  readonly enabled: boolean | undefined;
  readonly subtitle: string | null;
}

/**
 * How a phone reaches a provider: a list that opens a detail with Back, or
 * (Local Skills and Connectors, which keep their own pages) one select.
 */
type ProvidersPhoneNavigation =
  | {
      readonly kind: "list";
      /**
       * Changes on each navigation to a provider (a link, a sign-in, an
       * arrival at a named provider), which opens its detail; null opens on
       * the list. A background change of the default provider is not one.
       */
      readonly revealKey: number | null;
      /** The open provider tapped again: the caller counts it as chosen. */
      readonly onReopen: () => void;
    }
  | { readonly kind: "select" };

export function ProvidersLayout({
  rows,
  providerId,
  onSelect,
  phone,
  statusFilter,
  children,
}: {
  readonly rows: readonly ProviderNavigationRow[];
  readonly providerId: ProviderId;
  readonly onSelect: (providerId: ProviderId) => void;
  readonly phone: ProvidersPhoneNavigation;
  readonly statusFilter: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const mobile = useIsMobileViewport();
  const revealKey = phone.kind === "list" ? phone.revealKey : null;
  const [phoneList, setPhoneList] = useState(revealKey === null);
  const [seen, setSeen] = useState({ revealKey, mobile });
  if (seen.revealKey !== revealKey || seen.mobile !== mobile) {
    setSeen({ revealKey, mobile });
    // A navigation to a provider, or narrowing a window that shows one,
    // keeps that provider's detail in view.
    if (
      (revealKey !== null && revealKey !== seen.revealKey) ||
      (mobile && !seen.mobile)
    ) {
      setPhoneList(false);
    }
  }
  const showList = phone.kind === "list" && phoneList;
  // Filtering never changes the selected provider or discards its draft.
  const [railView, setRailView] = useState<ProviderRailView>(
    DEFAULT_PROVIDER_RAIL_VIEW,
  );
  const visibleProviders = filterProviderRail(rows, railView);
  return (
    // The detail stays mounted across every width, so an unsaved edit
    // survives a window crossing the phone breakpoint. Below md it lists
    // `rows`, not the filtered `visibleProviders`: search is a pointer
    // affordance and must never narrow what a phone can reach.
    <SettingsMasterDetail
      railLabel="Providers"
      phoneDetailHidden={showList}
      // Built only on a phone: a wide window would otherwise hold a second,
      // hidden list of every provider beside the rail.
      mobileSelect={
        mobile ? (
          <ProvidersPhoneNav
            phone={phone}
            showList={showList}
            rows={rows}
            providerId={providerId}
            onSelect={onSelect}
            onOpenDetail={() => setPhoneList(false)}
            onBack={() => setPhoneList(true)}
          />
        ) : null
      }
      rail={
        // The search row is a pinned SIBLING of the scroll box rather than the
        // first child of a scrolling column - the same shape the tab rail uses
        // below, and for the same reason: scrolling the list must never carry
        // the control that filters it out of reach.
        <>
          <ProviderRailControls
            view={railView}
            onViewChange={setRailView}
            resultCount={visibleProviders.length}
            statusFilter={statusFilter}
          />
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-2">
            {visibleProviders.length === 0 ? (
              <p className="px-2.5 py-2 text-ui-xs text-muted-foreground">
                No providers match.
              </p>
            ) : (
              <ProviderRailList
                providers={visibleProviders}
                activeId={providerId}
                // The open provider keeps its tab and drafts; the click still
                // counts as choosing it.
                onSelect={(id) => {
                  if (id !== providerId) onSelect(id);
                  else if (phone.kind === "list") phone.onReopen();
                }}
              />
            )}
          </div>
        </>
      }
    >
      {children}
    </SettingsMasterDetail>
  );
}

function ProvidersPhoneNav(props: {
  readonly phone: ProvidersPhoneNavigation;
  readonly showList: boolean;
  readonly rows: readonly ProviderNavigationRow[];
  readonly providerId: ProviderId;
  readonly onSelect: (providerId: ProviderId) => void;
  readonly onOpenDetail: () => void;
  readonly onBack: () => void;
}): ReactNode {
  const { rows, providerId, onSelect } = props;
  const { phone } = props;
  if (phone.kind === "select") {
    return (
      <SettingsMasterSelect
        label="Provider"
        value={providerId}
        options={rows.map((provider) => ({
          value: provider.providerId,
          label: PROVIDER_DISPLAY_NAMES[provider.providerId],
          icon: (
            <HarnessIcon
              harnessId={providerIdToGuiHarnessId(provider.providerId)}
            />
          ),
          trailing: null,
        }))}
        onSelect={onSelect}
      />
    );
  }
  if (props.showList) {
    return (
      <ProviderRailList
        providers={rows}
        activeId={providerId}
        onSelect={(next) => {
          // The open provider keeps its tab and any unsaved edit.
          if (next === providerId) phone.onReopen();
          else onSelect(next);
          props.onOpenDetail();
        }}
      />
    );
  }
  return (
    // A narrow column puts the provider's name under Back rather than
    // cutting it to a letter.
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-testid="providers-phone-back"
        onClick={props.onBack}
      >
        <ArrowLeft aria-hidden />
        Providers
      </Button>
      <span className="flex min-w-0 items-center gap-2 text-ui-sm font-medium text-foreground">
        <HarnessIcon harnessId={providerIdToGuiHarnessId(providerId)} />
        <span className="min-w-0 wrap-anywhere">
          {PROVIDER_DISPLAY_NAMES[providerId]}
        </span>
      </span>
    </div>
  );
}

function ProviderRailList(props: {
  readonly providers: readonly ProviderNavigationRow[];
  readonly activeId: ProviderId;
  readonly onSelect: (providerId: ProviderId) => void;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {props.providers.map((state) => (
        <ProviderRailButton
          key={state.providerId}
          state={state}
          selected={state.providerId === props.activeId}
          onSelect={props.onSelect}
        />
      ))}
    </div>
  );
}

function ProviderRailButton(props: {
  readonly state: ProviderNavigationRow;
  readonly selected: boolean;
  readonly onSelect: (providerId: ProviderId) => void;
}): ReactNode {
  const name = PROVIDER_DISPLAY_NAMES[props.state.providerId];
  const subtitle = props.state.subtitle;
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      onClick={() => props.onSelect(props.state.providerId)}
      data-settings-provider-id={props.state.providerId}
      data-settings-provider-enabled={props.state.enabled}
      className={railButtonClass(props.selected)}
    >
      <span className="flex min-w-0 items-start gap-2">
        <HarnessIcon
          harnessId={providerIdToGuiHarnessId(props.state.providerId)}
          className="mt-0.5"
        />
        <span className="min-w-0 whitespace-normal break-words">{name}</span>
      </span>
      {subtitle === null ? null : (
        <span className="min-w-0 whitespace-normal break-words pl-6 text-ui-xs text-muted-foreground">
          {subtitle}
        </span>
      )}
    </button>
  );
}

function railButtonClass(selected: boolean): string {
  return cn(
    "flex h-auto w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2.5 py-2 text-left text-ui-sm whitespace-normal break-words transition-colors focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring",
    selected
      ? "bg-accent text-accent-foreground"
      : "text-foreground/70 hover:bg-accent/60 hover:text-accent-foreground",
  );
}

function providerOffHintText(
  name: string,
  namesKey: boolean,
  canEnable: boolean,
  environmentName: string | null,
): string {
  if (!canEnable) {
    return environmentName !== null
      ? `${name} is off in ${environmentName}.`
      : `${name} is off on this computer.`;
  }
  return namesKey
    ? `${name} is off. Turn it on to add a key or change its settings.`
    : `${name} is off. Turn it on to change its settings.`;
}

/** The reason a dimmed, inert pane gives: the provider is off. */
export function ProviderOffHint(props: {
  readonly providerId: ProviderId;
  readonly namesKey: boolean;
  readonly canEnable: boolean;
  readonly environmentName: string | null;
}): ReactNode {
  const name = PROVIDER_DISPLAY_NAMES[props.providerId];
  return (
    <p
      className="px-0 pb-2 text-ui-xs text-muted-foreground"
      data-testid="provider-off-hint"
    >
      {providerOffHintText(
        name,
        props.namesKey,
        props.canEnable,
        props.environmentName,
      )}
    </p>
  );
}

// NOTE: the per-tab "has content" dot that used to render here is gone on
// purpose, not by oversight. It claimed "this tab holds something" but could
// not tell the truth about it: `general` lit up for every CLI-backed provider
// (candidates are never empty) INCLUDING cursor/amp, whose tab rendered
// nothing; `usage` lit up unconditionally for every rate-limit-capable
// provider whether or not anything was configured; and mcp/plugins/skills -
// the only three tabs that hold user-installed content - were hardcoded to
// never light up, so the tabs with real content were the ones that looked
// empty. It also drew in `bg-primary`, reading as "needs attention" for what
// was at best "is configured", using the same 1.5-unit dot the provider rail
// already spends on "provider disabled".
//
// If a per-tab signal comes back, split the two meanings and keep them split:
// a muted COUNT on mcp/plugins/skills once their list query is cached, and a
// warning-toned dot reserved for genuine attention (expired auth, config
// parse failure). Never one glyph for both.

/** Only the selected section scrolls on desktop. Phones scroll the settings surface. */
export function ProviderSections(props: {
  readonly providerId: ProviderId;
  readonly badge: ReactNode;
  readonly action: ReactNode;
  readonly footer: ReactNode;
  readonly beforeTabs: ReactNode;
  readonly tabs: readonly ProviderTabKey[];
  readonly activeTab: ProviderTabKey;
  readonly onActiveTabChange: (tab: ProviderTabKey) => void;
  /** Tabs dimmed and inert because the provider is off on this computer. */
  readonly inertTabs: readonly ProviderTabKey[];
  /** Whether turning the provider on is also what lets a key be added. */
  readonly offHintNamesKey: boolean;
  /** Whether the person can turn the provider on here. */
  readonly canEnable: boolean;
  /** Cloud/team environment name for read-only Viewer off hint (`<Provider> is off in <team>.`). */
  readonly environmentName: string | null;
  readonly renderSection: (tab: ProviderTabKey) => ReactNode;
}): ReactNode {
  const { providerId, tabs, activeTab, onActiveTabChange } = props;
  const inertTabs = new Set(props.inertTabs);
  const { mobile, dropdown, slotProps } = useProviderSectionLayout();
  const tabLabel = (tab: ProviderTabKey): string =>
    tab === "usage" && providerId === "antigravity"
      ? "Profiles"
      : PROVIDER_TAB_LABELS[tab];

  return (
    <div className="flex flex-1 flex-col gap-4 md:min-h-0">
      <SettingsDetailHeader
        title={PROVIDER_DISPLAY_NAMES[providerId]}
        description={PROVIDER_DESCRIPTIONS[providerId]}
        badge={props.badge}
        action={props.action}
        footer={props.footer}
      />
      {props.beforeTabs}
      <div className="flex flex-1 flex-col md:min-h-0">
        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            const next = tabs.find((tab) => tab === value);
            if (next === undefined) return;
            onActiveTabChange(next);
          }}
          // `gap-0`, with the rail-to-body spacing moved INSIDE the scroll box
          // as `pt-4`. With a gap here the scroll box would start 4 units below
          // the rail's rule, so content vanished in mid-air above itself; owned
          // by the body, the clip edge and the rule are the same line.
          className="flex flex-1 flex-col gap-0 md:min-h-0"
        >
          {inertTabs.has(activeTab) ? (
            <ProviderOffHint
              providerId={providerId}
              namesKey={props.offHintNamesKey}
              canEnable={props.canEnable}
              environmentName={props.environmentName}
            />
          ) : null}
          {mobile ? null : (
            <div {...slotProps}>
              <TabsList
                variant="line"
                className="w-max min-w-full shrink-0 justify-start"
              >
                {tabs.map((tab) => (
                  <TabsTrigger key={tab} value={tab} className="flex-none">
                    {tabLabel(tab)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          )}
          {dropdown ? (
            <ProviderSectionSelect
              tabs={tabs}
              activeTab={activeTab}
              onSelect={onActiveTabChange}
              labelFor={tabLabel}
            />
          ) : null}

          {tabs.map((tab) => (
            <TabsContent
              key={tab}
              value={tab}
              // A hidden or absent trigger cannot name the visible panel.
              {...(dropdown
                ? {
                    "aria-labelledby": undefined,
                    "aria-label": tabLabel(tab),
                  }
                : {})}
              data-host-override-inert-body={
                inertTabs.has(tab) ? "" : undefined
              }
              className={cn(
                "-mx-5 mt-0 px-5 pt-4 pb-5 transition-opacity duration-150 md:min-h-0 md:overflow-y-auto",
                inertTabs.has(tab) && "pointer-events-none opacity-50",
              )}
              {...(inertTabs.has(tab) ? { inert: true } : {})}
            >
              {props.renderSection(tab)}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </div>
  );
}

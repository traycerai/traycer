import type {
  GuiHarnessOption,
  GuiAgentModelOption,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { request, type Remote } from "./creation";

type Model = Pick<
  GuiAgentModelOption,
  | "slug"
  | "label"
  | "defaultReasoningEffort"
  | "supportedReasoningEfforts"
  | "defaultServiceTier"
  | "supportedServiceTiers"
>;
export interface Provider extends Pick<
  GuiHarnessOption,
  "label" | "id" | "supportedPermissionModes"
> {
  models: Model[];
  error: string | null;
}

function sampleModel(label: string): Model {
  return {
    slug: label.toLowerCase().replace(/ /g, "-"),
    label,
    defaultReasoningEffort: "medium",
    defaultServiceTier: null,
    supportedServiceTiers: [],
    supportedReasoningEfforts: ["Low", "Medium", "High"].map((level) => ({
      id: level.toLowerCase(),
      label: level,
      description: null,
    })),
  };
}

export async function catalog(
  remote: Remote | null,
  directory: string | null,
  active: Pick<ChatRunSettings, "profileId" | "harnessId"> | null,
): Promise<Provider[]> {
  if (remote === null)
    return [
      {
        id: "codex",
        label: "Codex",
        supportedPermissionModes: ["auto", "full_access"],
        models: [sampleModel("GPT-5.4"), sampleModel("GPT-5.4 mini")],
        error: null,
      },
      {
        id: "claude",
        label: "Claude Code",
        supportedPermissionModes: ["auto", "full_access"],
        models: [sampleModel("Sonnet 4.6"), sampleModel("Opus 4.6")],
        error: null,
      },
    ];
  const { harnesses } = await request(remote, "agent.gui.listHarnesses", {});
  return Promise.all(
    harnesses
      .filter((h) => h.enabled && h.modes.includes("gui"))
      .map(async (h): Promise<Provider> => {
        const base: Pick<
          Provider,
          "id" | "label" | "supportedPermissionModes"
        > = {
          id: h.id,
          label: h.label,
          supportedPermissionModes: h.supportedPermissionModes.length
            ? h.supportedPermissionModes
            : ["auto", "full_access"],
        };
        if (!h.available || h.authStatus === "unauthenticated") {
          return {
            ...base,
            models: [],
            error:
              h.authStatus === "unauthenticated"
                ? "Sign in on your computer."
                : h.availabilityPending
                  ? "Checking availability…"
                  : "Unavailable on this computer.",
          };
        }
        try {
          const { models } = await request(remote, "agent.gui.listModels", {
            harnessId: h.id,
            workingDirectory: directory,
            profileId: h.id === active?.harnessId ? active.profileId : null,
          });
          return {
            ...base,
            models: models.filter((m) => m.harnessId === h.id && m.slug.trim()),
            error: null,
          };
        } catch {
          return { ...base, models: [], error: "Couldn’t load models." };
        }
      }),
  );
}

export function providerTabs(
  providers: readonly Provider[],
  query: string,
  browsing: string | null,
  current: string | undefined,
) {
  const term = query.trim().toLowerCase();
  const tabs = term
    ? providers
        .map((provider) => ({
          ...provider,
          models: provider.models.filter((model) =>
            [provider.label, model.label, model.slug]
              .join(" ")
              .toLowerCase()
              .includes(term),
          ),
        }))
        .filter((provider) => provider.models.length > 0)
    : providers;
  const active =
    tabs.find((p) => p.id === browsing) ??
    tabs.find((p) => p.id === current) ??
    tabs.find((p) => p.models.length > 0) ??
    tabs[0];
  return { tabs, active };
}

export function selectModel(
  provider: Provider,
  model: Model,
  permissionMode: "full_access" | "auto",
  current: ChatRunSettings | null,
): ChatRunSettings {
  const keepProfile = current?.harnessId === provider.id;
  return {
    harnessId: provider.id,
    model: model.slug,
    permissionMode,
    reasoningEffort: model.defaultReasoningEffort,
    serviceTier: model.defaultServiceTier,
    agentMode: "regular",
    profileId: keepProfile ? current.profileId : null,
    ...(keepProfile && current.profileBinding
      ? { profileBinding: current.profileBinding }
      : {}),
    ultracode: false,
  };
}

export function initialSettings(
  providers: readonly Provider[],
): ChatRunSettings | null {
  const provider = providers.find(
    (p) => p.supportedPermissionModes.includes("auto") && p.models.length > 0,
  );
  return provider
    ? selectModel(provider, provider.models[0], "auto", null)
    : null;
}

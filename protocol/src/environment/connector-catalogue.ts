import type { ConnectorProviderId } from "./connector-bindings";
import { connectorProviderLabel } from "./connector-provider-labels";

export type ConnectorSignIn = "browser" | "browser_fixed_client" | "none";

export interface ConnectorCatalogueEntry {
  id: string;
  name: string;
  url: string;
  signIn: ConnectorSignIn;
  category: string;
}

export const CONNECTOR_CATALOGUE: readonly ConnectorCatalogueEntry[] = [
  {
    id: "github",
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    signIn: "browser_fixed_client",
    category: "Development",
  },
  {
    id: "gitlab",
    name: "GitLab",
    url: "https://gitlab.com/api/v4/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "linear",
    name: "Linear",
    url: "https://mcp.linear.app/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "atlassian",
    name: "Atlassian (Jira, Confluence)",
    url: "https://mcp.atlassian.com/v1/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "notion",
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "slack",
    name: "Slack",
    url: "https://mcp.slack.com/mcp",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "sentry",
    name: "Sentry",
    url: "https://mcp.sentry.dev/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "datadog",
    name: "Datadog",
    url: "https://mcp.datadoghq.com/v1/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "posthog",
    name: "PostHog",
    url: "https://mcp.posthog.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "vercel",
    name: "Vercel",
    url: "https://mcp.vercel.com",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "cloudflare",
    name: "Cloudflare",
    url: "https://mcp.cloudflare.com/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "supabase",
    name: "Supabase",
    url: "https://mcp.supabase.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "neon",
    name: "Neon",
    url: "https://mcp.neon.tech/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "planetscale",
    name: "PlanetScale",
    url: "https://mcp.pscale.dev/mcp/planetscale",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "prisma-postgres",
    name: "Prisma Postgres",
    url: "https://mcp.prisma.io/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "stripe",
    name: "Stripe",
    url: "https://mcp.stripe.com",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "figma",
    name: "Figma",
    url: "https://mcp.figma.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "context7",
    name: "Context7 (library docs)",
    url: "https://mcp.context7.com/mcp",
    signIn: "none",
    category: "Development",
  },
  {
    id: "hugging-face",
    name: "Hugging Face",
    url: "https://huggingface.co/mcp",
    signIn: "none",
    category: "Development",
  },
  {
    id: "canva",
    name: "Canva",
    url: "https://mcp.canva.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "asana",
    name: "Asana",
    url: "https://mcp.asana.com/v2/mcp",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "monday",
    name: "monday.com",
    url: "https://mcp.monday.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "clickup",
    name: "ClickUp",
    url: "https://mcp.clickup.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "airtable",
    name: "Airtable",
    url: "https://mcp.airtable.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "intercom",
    name: "Intercom",
    url: "https://mcp.intercom.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "hubspot",
    name: "HubSpot",
    url: "https://mcp.hubspot.com",
    signIn: "browser_fixed_client",
    category: "Business",
  },
  {
    id: "box",
    name: "Box",
    url: "https://mcp.box.com",
    signIn: "browser_fixed_client",
    category: "Productivity",
  },
  {
    id: "netlify",
    name: "Netlify",
    url: "https://netlify-mcp.netlify.app/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "circleci",
    name: "CircleCI",
    url: "https://mcp.circleci.com/v1/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "pagerduty",
    name: "PagerDuty",
    url: "https://mcp.pagerduty.com/mcp",
    signIn: "browser_fixed_client",
    category: "Observability",
  },
  {
    id: "zapier",
    name: "Zapier",
    url: "https://mcp.zapier.com/api/mcp/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "honeycomb",
    name: "Honeycomb",
    url: "https://mcp.honeycomb.io/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "render",
    name: "Render",
    url: "https://mcp.render.com/mcp",
    signIn: "browser_fixed_client",
    category: "Development",
  },
  {
    id: "webflow",
    name: "Webflow",
    url: "https://mcp.webflow.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "dropbox",
    name: "Dropbox",
    url: "https://mcp.dropbox.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "granola",
    name: "Granola",
    url: "https://mcp.granola.ai/mcp",
    signIn: "browser",
    category: "Productivity",
  },
  {
    id: "buildkite",
    name: "Buildkite",
    url: "https://mcp.buildkite.com/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "launchdarkly",
    name: "LaunchDarkly",
    url: "https://mcp.launchdarkly.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "mixpanel",
    name: "Mixpanel",
    url: "https://mcp.mixpanel.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "amplitude",
    name: "Amplitude",
    url: "https://mcp.amplitude.com/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "expo",
    name: "Expo",
    url: "https://mcp.expo.dev/mcp",
    signIn: "browser",
    category: "Development",
  },
  {
    id: "square",
    name: "Square",
    url: "https://mcp.squareup.com/sse",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "paypal",
    name: "PayPal",
    url: "https://mcp.paypal.com/mcp",
    signIn: "browser",
    category: "Business",
  },
  {
    id: "grafana-cloud",
    name: "Grafana Cloud",
    url: "https://mcp.grafana.com/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "statsig",
    name: "Statsig",
    url: "https://api.statsig.com/v1/mcp",
    signIn: "browser",
    category: "Data",
  },
  {
    id: "jam",
    name: "Jam",
    url: "https://mcp.jam.dev/mcp",
    signIn: "browser",
    category: "Observability",
  },
  {
    id: "plain",
    name: "Plain",
    url: "https://mcp.plain.com/mcp",
    signIn: "browser",
    category: "Productivity",
  },
];

/** A service with direct events and no MCP server; absent from MCP lists. */
export interface ConnectorServiceOnlyEntry {
  id: ConnectorProviderId;
  name: string;
  connectScope: "environment" | "bot";
}

export const CONNECTOR_SERVICE_ONLY_CATALOGUE: readonly ConnectorServiceOnlyEntry[] =
  (["discord", "telegram", "teams", "webhook"] as const).map((id) => ({
    id,
    name: connectorProviderLabel(id),
    connectScope: id === "webhook" || id === "telegram" ? "bot" : "environment",
  }));

/** The direct-install provider behind each catalogue id that has one. */
export const CONNECTOR_CATALOGUE_PROVIDERS: Readonly<
  Partial<Record<string, ConnectorProviderId>>
> = {
  slack: "slack",
  github: "github",
  sentry: "sentry",
  linear: "linear",
  gitlab: "gitlab",
  atlassian: "jira",
  pagerduty: "pagerduty",
  discord: "discord",
  telegram: "telegram",
  teams: "teams",
  webhook: "webhook",
};

/** An MCP-only catalogue id, or an id no catalogue lists, has no provider. */
export function connectorCatalogueProvider(
  catalogueId: string,
): ConnectorProviderId | null {
  return Object.hasOwn(CONNECTOR_CATALOGUE_PROVIDERS, catalogueId)
    ? (CONNECTOR_CATALOGUE_PROVIDERS[catalogueId] ?? null)
    : null;
}

/** The display name across both catalogues; an unlisted id has none. */
export function connectorCatalogueName(catalogueId: string): string | null {
  return (
    CONNECTOR_CATALOGUE.find((entry) => entry.id === catalogueId)?.name ??
    CONNECTOR_SERVICE_ONLY_CATALOGUE.find((entry) => entry.id === catalogueId)
      ?.name ??
    null
  );
}

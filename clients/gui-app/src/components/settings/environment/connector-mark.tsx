import type { ReactNode } from "react";
import { Webhook } from "lucide-react";
import { cn } from "@/lib/utils";

/** Where the marks live, relative to this file. */
const MARK_DIR = "../../../assets/connector-marks/";

/**
 * Bundled URLs of the marks, keyed by their path relative to this file. Never
 * inlined, so each file ships byte for byte. Relative, not root-absolute: the
 * desktop renderer builds this file under its own Vite root, where
 * `/src/...` names no file and the glob would match nothing.
 */
const MARK_URLS = import.meta.glob<string>(
  "../../../assets/connector-marks/*.{svg,png,jpg,ico}",
  { eager: true, query: "?no-inline", import: "default" },
);

/**
 * Each service's own published mark, byte for byte, from
 * `assets/connector-marks/`; sources and checksums are in its NOTICE.md.
 * A pair is the vendor's variant for the light and the dark theme.
 */
const MARKS: Readonly<Record<string, readonly [light: string, dark: string]>> =
  {
    github: ["github-light.svg", "github-dark.svg"],
    gitlab: ["gitlab-light.svg", "gitlab-dark.svg"],
    linear: ["linear-light.svg", "linear-dark.svg"],
    atlassian: ["atlassian-light.svg", "atlassian-dark.svg"],
    jira: ["jira.svg", "jira.svg"],
    notion: ["notion.png", "notion.png"],
    slack: ["slack.svg", "slack.svg"],
    sentry: ["sentry-light.svg", "sentry-dark.svg"],
    datadog: ["datadog-light.svg", "datadog-dark.svg"],
    posthog: ["posthog-light.svg", "posthog-dark.svg"],
    vercel: ["vercel-light.svg", "vercel-dark.svg"],
    cloudflare: ["cloudflare.svg", "cloudflare.svg"],
    supabase: ["supabase.svg", "supabase.svg"],
    neon: ["neon-light.svg", "neon-dark.svg"],
    planetscale: ["planetscale-light.svg", "planetscale-dark.svg"],
    "prisma-postgres": ["prisma-postgres.svg", "prisma-postgres.svg"],
    stripe: ["stripe-light.svg", "stripe-dark.svg"],
    figma: ["figma.svg", "figma.svg"],
    context7: ["context7.png", "context7.png"],
    "hugging-face": ["hugging-face.svg", "hugging-face.svg"],
    canva: ["canva.svg", "canva.svg"],
    asana: ["asana-vertical.jpg", "asana-vertical.jpg"],
    monday: ["monday-light.png", "monday-dark.png"],
    clickup: ["clickup.svg", "clickup.svg"],
    airtable: ["airtable.svg", "airtable.svg"],
    intercom: ["intercom.svg", "intercom.svg"],
    hubspot: ["hubspot-light.svg", "hubspot-dark.svg"],
    box: ["box.png", "box.png"],
    netlify: ["netlify-light.svg", "netlify-dark.svg"],
    circleci: ["circleci.png", "circleci.png"],
    pagerduty: ["pagerduty.svg", "pagerduty.svg"],
    zapier: ["zapier-mcp.svg", "zapier-mcp.svg"],
    honeycomb: ["honeycomb.png", "honeycomb.png"],
    render: ["render-light.svg", "render-dark.svg"],
    webflow: ["webflow-blue.svg", "webflow-white.svg"],
    dropbox: ["dropbox-glyph.svg", "dropbox-glyph.svg"],
    granola: ["granola.svg", "granola.svg"],
    buildkite: ["buildkite.svg", "buildkite.svg"],
    launchdarkly: ["launchdarkly-light.svg", "launchdarkly-dark.svg"],
    mixpanel: ["mixpanel-light.svg", "mixpanel-dark.svg"],
    amplitude: ["amplitude-light.svg", "amplitude-dark.svg"],
    expo: ["expo-light.svg", "expo-dark.png"],
    square: ["square.ico", "square.ico"],
    paypal: ["paypal.png", "paypal.png"],
    "grafana-cloud": ["grafana-cloud.svg", "grafana-cloud.svg"],
    statsig: ["statsig-light.svg", "statsig-dark.svg"],
    jam: ["jam.png", "jam.png"],
    plain: ["plain.svg", "plain.svg"],
    discord: ["discord-light.svg", "discord-dark.svg"],
    teams: ["teams.svg", "teams.svg"],
    telegram: ["telegram.svg", "telegram.svg"],
  };

/** Figma's brand book sets its icon on white or black only. */
const TILE_MARKS = new Set(["figma"]);

/** Wordmarks and lockups fill more of the box than a symbol does. */
const MARK_SIZES: Readonly<Record<string, string>> = {
  figma: "size-10",
  zapier: "size-9",
  monday: "size-9",
  asana: "size-9",
  paypal: "size-9",
  stripe: "size-8",
  webhook: "size-5",
};

/** The same in the Connectors list, whose box is smaller. */
const LIST_MARK_SIZES: Readonly<Record<string, string>> = {
  figma: "size-9",
  zapier: "size-8",
  monday: "size-8",
  asana: "size-8",
  paypal: "size-8",
  stripe: "size-8",
};

/** The bundled URL of a mark file; `null` for one this build does not carry. */
function markUrl(file: string): string | null {
  const key = `${MARK_DIR}${file}`;
  return Object.hasOwn(MARK_URLS, key) ? MARK_URLS[key] : null;
}

/**
 * The bundled URLs of a catalogue or service id's mark, light then dark;
 * `null` when the id has no mark or either file is not in the build.
 */
function connectorMarkUrls(
  id: string,
): readonly [light: string, dark: string] | null {
  if (!Object.hasOwn(MARKS, id)) return null;
  const [lightFile, darkFile] = MARKS[id];
  const light = markUrl(lightFile);
  const dark = markUrl(darkFile);
  return light === null || dark === null ? null : [light, dark];
}

/**
 * A catalogue or service id's mark in both themes, else the fallback. A
 * webhook belongs to no service, so the app draws its icon.
 */
export function ConnectorMarkImage(props: {
  readonly id: string;
  readonly className: string;
  readonly fallback: ReactNode;
}): ReactNode {
  if (props.id === "webhook") return <Webhook className={props.className} />;
  const urls = connectorMarkUrls(props.id);
  if (urls === null) return props.fallback;
  const [light, dark] = urls;
  const className = cn(
    props.className,
    "object-contain",
    // GitLab's file leaves a wide margin around its mark.
    props.id === "gitlab" && "scale-190",
  );
  return light === dark ? (
    <img alt="" src={light} className={className} />
  ) : (
    <>
      <img alt="" src={light} className={cn(className, "dark:hidden")} />
      <img alt="" src={dark} className={cn(className, "hidden dark:block")} />
    </>
  );
}

/** What stands for a connector whose service has no mark. */
function initialOf(name: string): string {
  return name.trim().slice(0, 1).toUpperCase();
}

/**
 * A row's mark: the service's own, or the row's initial. A custom server
 * shows its initial; nothing asks a third party for its host's icon.
 */
export function ConnectorMark(props: {
  readonly name: string;
  readonly catalogueId: string | null;
}): ReactNode {
  const id = props.catalogueId;
  const initial = initialOf(props.name);
  const content =
    id === null ? (
      initial
    ) : (
      <ConnectorMarkImage
        id={id}
        className={Object.hasOwn(MARK_SIZES, id) ? MARK_SIZES[id] : "size-6"}
        fallback={initial}
      />
    );
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-lg text-ui-sm font-semibold text-muted-foreground",
        id !== null && TILE_MARKS.has(id)
          ? "bg-white dark:bg-black"
          : "bg-foreground/6",
      )}
    >
      {content}
    </span>
  );
}

function listMarkGround(id: string | null): string {
  if (id !== null && TILE_MARKS.has(id)) return "bg-white dark:bg-black";
  // Square's file is black on nothing, for a light ground only.
  if (id === "square") return "bg-white";
  return "bg-foreground/6 group-enabled/tile:group-hover/tile:bg-transparent";
}

/** A mark in the Connectors list, on a row or a tile. */
export function ConnectorListMark(props: {
  readonly name: string;
  readonly catalogueId: string | null;
}): ReactNode {
  const id = props.catalogueId;
  const initial = initialOf(props.name);
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg text-ui font-semibold in-[button]:@max-[560px]:size-8",
        listMarkGround(id),
      )}
    >
      {id === null ? (
        initial
      ) : (
        <ConnectorMarkImage
          id={id}
          className={cn(
            "shrink-0",
            Object.hasOwn(LIST_MARK_SIZES, id) ? LIST_MARK_SIZES[id] : "size-5",
          )}
          fallback={initial}
        />
      )}
    </span>
  );
}

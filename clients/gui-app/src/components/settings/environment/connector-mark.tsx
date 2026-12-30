import type { CSSProperties, ReactNode } from "react";
import { Webhook } from "lucide-react";
import { TraycerIcon } from "@/components/home/pickers/harness-icons";
import { cn } from "@/lib/utils";

/** Where the marks live, relative to this file. */
const MARK_DIR = "../../../assets/connector-marks/";

/**
 * Default URLs of the marks, kept as separate files. Paths are relative because the
 * desktop renderer builds this file under its own Vite root, where
 * `/src/...` names no file and the glob would match nothing.
 */
const MARK_URLS = import.meta.glob<string>(
  "../../../assets/connector-marks/*.{svg,png,ico}",
  { eager: true, query: "?no-inline", import: "default" },
);

// A collapsed activity line can put several brands on the first frame.
// Keep their original files available without a second resource load.
const ACTIVITY_MARK_URLS = import.meta.glob<string>(
  "../../../assets/connector-marks/{github-*,gitlab,linear-*,jira,slack,sentry-*,pagerduty,discord-dark,teams,telegram}.{svg,png}",
  { eager: true, query: "?inline", import: "default" },
);

/** The box every size in `MARKS` is given for; another box scales them. */
const FULL_SIZE = 36;

/** The app's own tint. A tile paints its own when it is pointed at. */
const NEUTRAL_TINT =
  "bg-foreground/6 group-enabled/tile:group-hover/tile:bg-transparent";

const LIGHT_HAIRLINE =
  "outline outline-1 -outline-offset-1 outline-border dark:outline-none";

/** What a mark sits on. */
interface MarkGround {
  /** Its colour; `null` for the app's own tint. */
  readonly color: string | null;
  /** White would have no edge on a light page. */
  readonly lightHairline: boolean;
}

const NEUTRAL: MarkGround = { color: null, lightHairline: false };
const WHITE: MarkGround = { color: "bg-white", lightHairline: true };
/** The file paints its own white, to its edge. */
const OWN_WHITE: MarkGround = { color: null, lightHairline: true };
/** Figma's brand book sets its icon on white or black only. */
const WHITE_OR_BLACK: MarkGround = {
  color: "bg-white dark:bg-black",
  lightHairline: true,
};
const ATLASSIAN_BLUE: MarkGround = {
  color: "bg-[#1868DB]",
  lightHairline: false,
};
const DISCORD_BLURPLE: MarkGround = {
  color: "bg-[#5865F2]",
  lightHairline: false,
};

interface ServiceMark {
  /** The vendor's files for the light and the dark theme. */
  readonly files: readonly [light: string, dark: string];
  /** The mark's side in a 36 px box. A larger one is cut at the box's edge. */
  readonly size: number;
  readonly ground: MarkGround;
}

function single(file: string, size: number, ground: MarkGround): ServiceMark {
  return { files: [file, file], size, ground };
}

function themed(
  light: string,
  dark: string,
  size: number,
  ground: MarkGround,
): ServiceMark {
  return { files: [light, dark], size, ground };
}

/**
 * Each service's own published mark, byte for byte, from
 * `assets/connector-marks/`; sources and checksums are in its NOTICE.md. How
 * large a mark is and what it sits on are decided here for every place that
 * draws one.
 */
const MARKS: Readonly<Record<string, ServiceMark>> = {
  github: themed("github-light.svg", "github-dark.svg", 24, NEUTRAL),
  gitlab: single("gitlab.png", 22, NEUTRAL),
  linear: themed("linear-light.svg", "linear-dark.svg", 22, NEUTRAL),
  atlassian: single("atlassian-dark.svg", 22, ATLASSIAN_BLUE),
  jira: single("jira.svg", 20, NEUTRAL),
  notion: single("notion.png", 24, NEUTRAL),
  slack: single("slack.svg", 22, NEUTRAL),
  sentry: themed("sentry-light.svg", "sentry-dark.svg", 24, NEUTRAL),
  datadog: single("datadog.png", 36, OWN_WHITE),
  posthog: single("posthog-light.svg", 26, WHITE),
  vercel: themed("vercel-light.svg", "vercel-dark.svg", 20, NEUTRAL),
  cloudflare: single("cloudflare.svg", 26, NEUTRAL),
  supabase: single("supabase.svg", 22, NEUTRAL),
  neon: themed("neon-light.svg", "neon-dark.svg", 24, NEUTRAL),
  planetscale: themed(
    "planetscale-light.svg",
    "planetscale-dark.svg",
    22,
    NEUTRAL,
  ),
  "prisma-postgres": single("prisma-postgres.svg", 22, NEUTRAL),
  stripe: single("stripe.svg", 36, NEUTRAL),
  figma: single("figma.svg", 36, WHITE_OR_BLACK),
  context7: single("context7.png", 38, NEUTRAL),
  "hugging-face": single("hugging-face.svg", 26, NEUTRAL),
  canva: single("canva.svg", 30, NEUTRAL),
  asana: single("asana.ico", 24, NEUTRAL),
  monday: single("monday.png", 36, OWN_WHITE),
  clickup: single("clickup.svg", 24, NEUTRAL),
  airtable: single("airtable.svg", 36, OWN_WHITE),
  intercom: single("intercom.svg", 38, NEUTRAL),
  hubspot: single("hubspot.png", 36, NEUTRAL),
  box: single("box.png", 36, NEUTRAL),
  netlify: themed("netlify-light.svg", "netlify-dark.svg", 24, NEUTRAL),
  circleci: single("circleci.png", 26, NEUTRAL),
  pagerduty: single("pagerduty.svg", 36, NEUTRAL),
  zapier: single("zapier-mcp.svg", 36, NEUTRAL),
  honeycomb: single("honeycomb.png", 26, WHITE),
  render: themed("render-light.svg", "render-dark.svg", 36, NEUTRAL),
  webflow: single("webflow.png", 36, NEUTRAL),
  dropbox: single("dropbox-glyph.svg", 34, NEUTRAL),
  granola: single("granola.svg", 38, NEUTRAL),
  buildkite: single("buildkite.svg", 24, NEUTRAL),
  launchdarkly: themed(
    "launchdarkly-light.svg",
    "launchdarkly-dark.svg",
    24,
    NEUTRAL,
  ),
  mixpanel: single("mixpanel.svg", 24, NEUTRAL),
  amplitude: single("amplitude.svg", 28, WHITE),
  expo: themed("expo-light.svg", "expo-dark.png", 22, NEUTRAL),
  square: single("square.png", 36, NEUTRAL),
  paypal: single("paypal.svg", 24, WHITE),
  "grafana-cloud": single("grafana-cloud.svg", 24, NEUTRAL),
  statsig: single("statsig-dark.svg", 36, NEUTRAL),
  jam: single("jam.png", 38, OWN_WHITE),
  plain: single("plain.svg", 36, NEUTRAL),
  discord: single("discord-dark.svg", 22, DISCORD_BLURPLE),
  teams: single("teams.svg", 24, NEUTRAL),
  telegram: single("telegram.svg", 28, NEUTRAL),
};

/** The bundled URL of a mark file; `null` for one this build does not carry. */
function markUrl(file: string, inline: boolean): string | null {
  const key = `${MARK_DIR}${file}`;
  if (inline && Object.hasOwn(ACTIVITY_MARK_URLS, key))
    return ACTIVITY_MARK_URLS[key];
  return Object.hasOwn(MARK_URLS, key) ? MARK_URLS[key] : null;
}

interface FoundMark {
  readonly mark: ServiceMark;
  readonly urls: readonly [light: string, dark: string];
}

/**
 * A catalogue or service id's mark; `null` when the id has none or either
 * file is not in the build.
 */
function findMark(id: string | null, inline: boolean): FoundMark | null {
  if (id === null || !Object.hasOwn(MARKS, id)) return null;
  const mark = MARKS[id];
  const light = markUrl(mark.files[0], inline);
  const dark = markUrl(mark.files[1], inline);
  return light === null || dark === null ? null : { mark, urls: [light, dark] };
}

/** The vendor's file for the theme on screen. */
function ThemedMark(props: {
  readonly urls: readonly [light: string, dark: string];
  readonly className: string;
}): ReactNode {
  const [light, dark] = props.urls;
  const { className } = props;
  const decoding = light.startsWith("data:") ? "sync" : undefined;
  return light === dark ? (
    <img alt="" decoding={decoding} src={light} className={className} />
  ) : (
    <>
      <img
        alt=""
        decoding={decoding}
        src={light}
        className={cn(className, "dark:hidden")}
      />
      <img
        alt=""
        decoding={decoding}
        src={dark}
        className={cn(className, "hidden dark:block")}
      />
    </>
  );
}

/** A mark on its ground, as large in the box as the table says. */
function MarkOnGround(props: {
  readonly found: FoundMark;
  readonly className: string;
}): ReactNode {
  const { mark, urls } = props.found;
  return (
    <span
      aria-hidden
      className={cn(
        "flex items-center justify-center overflow-hidden",
        props.className,
        mark.ground.color,
        mark.ground.lightHairline && LIGHT_HAIRLINE,
      )}
      style={
        {
          "--mark-side": `${(mark.size / FULL_SIZE) * 100}%`,
        } as CSSProperties
      }
    >
      <ThemedMark
        urls={urls}
        className="size-[var(--mark-side)] max-w-none shrink-0 object-contain"
      />
    </span>
  );
}

/** The icon the app draws for what no outside service stands behind. */
function ownIcon(id: string | null, className: string): ReactNode {
  if (id === "webhook") return <Webhook className={className} />;
  if (id === "traycer")
    return <TraycerIcon aria-hidden className={className} />;
  return null;
}

/**
 * A catalogue or service id's mark where the place around it draws no box,
 * else the fallback. A mark that needs a ground, or that fills its box, comes
 * as a small rounded box of the same size.
 */
export function ConnectorMarkImage(props: {
  readonly id: string;
  readonly className: string;
  readonly fallback: ReactNode;
  readonly inline?: boolean | undefined;
}): ReactNode {
  const found = findMark(props.id, props.inline === true);
  if (found === null)
    return ownIcon(props.id, props.className) ?? props.fallback;
  const { ground, size } = found.mark;
  return ground.color === null && size < FULL_SIZE ? (
    <ThemedMark
      urls={found.urls}
      className={cn(props.className, "object-contain")}
    />
  ) : (
    <MarkOnGround
      found={found}
      className={cn("shrink-0", props.className, "rounded-[22%]")}
    />
  );
}

/**
 * A service's mark in its box, or the fallback in a plain one. The caller
 * gives the box its side, its corners and the fallback's text.
 */
export function ConnectorMarkBox(props: {
  readonly id: string | null;
  readonly className: string;
  readonly fallback: ReactNode;
}): ReactNode {
  const found = findMark(props.id, false);
  if (found !== null) {
    return (
      <MarkOnGround
        found={found}
        className={cn(
          "shrink-0",
          found.mark.ground.color === null && NEUTRAL_TINT,
          props.className,
        )}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center",
        NEUTRAL_TINT,
        props.className,
      )}
    >
      {ownIcon(props.id, "size-5") ?? props.fallback}
    </span>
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
  return (
    <ConnectorMarkBox
      id={props.catalogueId}
      className="size-10 rounded-lg text-ui-sm font-semibold text-muted-foreground"
      fallback={initialOf(props.name)}
    />
  );
}

/** A mark in the Connectors list, on a row or a tile. */
export function ConnectorListMark(props: {
  readonly name: string;
  readonly catalogueId: string | null;
}): ReactNode {
  return (
    <ConnectorMarkBox
      id={props.catalogueId}
      className="size-9 rounded-lg text-ui font-semibold in-[button]:@max-[560px]:size-8"
      fallback={initialOf(props.name)}
    />
  );
}

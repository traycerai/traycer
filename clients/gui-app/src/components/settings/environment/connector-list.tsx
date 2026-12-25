import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Plus, Search } from "lucide-react";
import {
  CONNECTOR_CATEGORIES,
  CONNECTOR_LIST_COPY as COPY,
} from "@traycer/protocol/environment/connector-list";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { useConnectorFocus } from "./use-connector-focus";

export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number] | null;

/** Opens the form for a connector of the person's own, from the button pressed. */
export type AddCustom = (
  /** What the form starts with. */
  text: string,
  button: HTMLButtonElement,
) => void;

/** Beside the page's title. */
export function ConnectorListControls(props: {
  readonly search: string;
  readonly onSearch: (value: string) => void;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { onAddCustom } = props;
  return (
    <>
      <InputGroup className="max-sm:order-last max-sm:basis-full sm:max-w-64 sm:flex-1">
        <InputGroupAddon align="inline-start">
          <Search className="size-4" aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          type="search"
          aria-label={COPY.search}
          placeholder={COPY.search}
          value={props.search}
          onChange={(event) => props.onSearch(event.target.value)}
        />
      </InputGroup>
      {onAddCustom === null ? null : (
        <Button
          type="button"
          variant="outline"
          onClick={(event) => onAddCustom("", event.currentTarget)}
        >
          {COPY.addCustom}
        </Button>
      )}
    </>
  );
}

/**
 * Speaks a connector's name and standing whenever its standing changes, and
 * keeps no words that the list doesn't show any more.
 */
function ConnectorAnnouncements(props: {
  readonly section: RefObject<HTMLElement | null>;
}): ReactNode {
  const { section } = props;
  const [said, setSaid] = useState("");
  useEffect(() => {
    const root = section.current;
    if (root === null) return;
    const heard = new Map<string, string>();
    let spoken: readonly string[] = [];
    const listen = () => {
      const present = new Set<string>();
      const shown = new Set<string>();
      const news: string[] = [];
      for (const line of root.querySelectorAll<HTMLElement>(
        "[data-connector-status]",
      )) {
        const connector =
          line.closest<HTMLElement>("[data-connector]")?.dataset.connector ??
          "";
        const text = `${line.dataset.connectorStatus ?? ""}: ${line.textContent}`;
        present.add(connector);
        shown.add(text);
        if (heard.get(connector) === text) continue;
        heard.set(connector, text);
        news.push(text);
      }
      for (const item of root.querySelectorAll<HTMLElement>(
        "[data-connector]",
      )) {
        const connector = item.dataset.connector ?? "";
        if (!present.has(connector)) heard.delete(connector);
      }
      return { shown, news };
    };
    listen();
    const changes = new MutationObserver(() => {
      const { shown, news } = listen();
      if (news.length === 0 && spoken.every((text) => shown.has(text))) return;
      spoken = news;
      setSaid(news.join(". "));
    });
    changes.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => changes.disconnect();
  }, [section]);
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}

export function ConnectorList(props: {
  readonly children: ReactNode;
}): ReactNode {
  const section = useRef<HTMLElement>(null);
  useConnectorFocus(section);
  return (
    <>
      <section
        ref={section}
        tabIndex={-1}
        aria-label={COPY.title}
        className="@container flex min-w-0 flex-col gap-6 outline-none"
      >
        {props.children}
      </section>
      <ConnectorAnnouncements section={section} />
    </>
  );
}

function ListHeading(props: {
  readonly title: string;
  readonly count: number;
}): ReactNode {
  return (
    <h2 className="text-ui-sm font-semibold">
      {props.title}{" "}
      <span className="font-normal text-muted-foreground">{props.count}</span>
    </h2>
  );
}

export function YourConnectors(props: {
  readonly count: number;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <ListHeading title={COPY.yours} count={props.count} />
      <ul className="overflow-hidden rounded-lg border border-border/60 divide-y divide-border/60">
        {props.children}
      </ul>
    </div>
  );
}

export function ConnectorsToAdd(props: {
  readonly count: number;
  readonly category: ConnectorCategory;
  /** Null while a search looks through every category. */
  readonly onCategory: ((category: ConnectorCategory) => void) | null;
  readonly children: ReactNode;
}): ReactNode {
  const { category, onCategory } = props;
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-7 flex-wrap items-center gap-x-3.5 gap-y-2">
        <ListHeading title={COPY.add} count={props.count} />
        {onCategory === null ? null : (
          <div
            role="group"
            aria-label={COPY.category}
            className="ml-auto flex flex-wrap gap-1 @max-[560px]:ml-0 @max-[560px]:basis-full"
          >
            {[null, ...CONNECTOR_CATEGORIES].map((choice) => (
              <Button
                key={choice ?? COPY.everyCategory}
                type="button"
                variant="muted"
                size="sm"
                className="rounded-full"
                aria-pressed={category === choice}
                onClick={() => onCategory(choice)}
              >
                {choice ?? COPY.everyCategory}
              </Button>
            ))}
          </div>
        )}
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,210px),1fr))] gap-2 @max-[560px]:grid-cols-2 @max-[560px]:gap-1.75 @max-[300px]:grid-cols-1">
        {props.children}
      </ul>
    </div>
  );
}

export function NoConnectorMatches(props: {
  readonly search: string;
  /** Null where the person can't change connectors. */
  readonly onAddCustom: AddCustom | null;
}): ReactNode {
  const { search, onAddCustom } = props;
  return (
    <div className="flex flex-wrap items-center gap-2.5 text-ui-sm text-muted-foreground">
      <span role="status">{COPY.noMatches}</span>
      {onAddCustom === null ? null : (
        <Button
          type="button"
          variant="outline"
          className="max-w-full"
          onClick={(event) => onAddCustom(search, event.currentTarget)}
        >
          <Plus aria-hidden />
          <span className="truncate">{COPY.addAsCustom(search)}</span>
        </Button>
      )}
    </div>
  );
}

import type { ReactNode } from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export interface ScriptOsTab<Key extends string> {
  readonly key: Key;
  readonly label: string;
  /** A dot after the label: this platform has a script of its own. */
  readonly marked: boolean;
}

/**
 * The frame of a script box: one tab per platform on top, and each platform's
 * `TabsContent` as `children` under it.
 */
export function ScriptOsTabs<Key extends string>(props: {
  readonly tabs: readonly ScriptOsTab<Key>[];
  readonly value: Key;
  readonly onValueChange: (next: Key) => void;
  readonly ariaLabel: string;
  /** What follows the tabs on their strip. `null`: the tabs fill it. */
  readonly trailing: ReactNode;
  /** Focus in the box colours its frame, as one editor's. */
  readonly focusFrame: boolean;
  readonly children: ReactNode;
}) {
  const { tabs, trailing } = props;
  return (
    <Tabs
      value={props.value}
      onValueChange={(next) => {
        const tab = tabs.find(({ key }) => key === next);
        if (tab !== undefined) props.onValueChange(tab.key);
      }}
      className={cn(
        "gap-0 overflow-hidden rounded-lg border border-foreground/15 bg-foreground/3",
        props.focusFrame && "focus-within:border-ring",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center border-b border-foreground/10 bg-foreground/5">
        <TabsList
          size="sm"
          aria-label={props.ariaLabel}
          className={cn(
            "justify-start rounded-none bg-transparent p-1 group-data-[orientation=horizontal]/tabs:h-auto",
            trailing === null ? "w-full" : "me-auto",
          )}
        >
          {tabs.map((tab) => (
            <TabsTrigger key={tab.key} value={tab.key} className="min-h-8">
              <span>{tab.label}</span>
              {tab.marked ? (
                <span
                  aria-hidden
                  className="size-1.5 rounded-full bg-primary"
                />
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
        {trailing}
      </div>
      {props.children}
    </Tabs>
  );
}

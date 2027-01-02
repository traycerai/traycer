import {
  useEffect,
  useEffectEvent,
  type ComponentType,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { OpeningSign } from "@/components/loading/opening-sign";
import {
  deferredComponent,
  type DeferredComponent,
} from "@/lib/deferred-component";

interface WindowProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Loads `part` while `wanted`, and answers whether it is here. `onFailed` runs
 * when it cannot load, for a place that must not stay open without it.
 */
export function useLoadWhile(
  part: Pick<DeferredComponent<never>, "preload" | "useLoaded">,
  wanted: boolean,
  onFailed: () => void,
): boolean {
  const loaded = part.useLoaded();
  const failed = useEffectEvent(onFailed);
  const missing = wanted && !loaded;
  useEffect(() => {
    if (!missing) return;
    let waiting = true;
    part.preload().catch(() => {
      if (waiting) failed();
    });
    return () => {
      waiting = false;
    };
  }, [part, missing]);
  return loaded;
}

/**
 * A dialog whose code loads when it first opens. Until then an opening sign
 * stands for it. A load that fails closes it and says so, and the page it was
 * opened from stays as it is.
 */
export function deferredWindow<Props extends WindowProps>(
  load: () => Promise<ComponentType<Props>>,
  failure: string,
): Pick<DeferredComponent<Props>, "Component" | "preload"> {
  const part = deferredComponent(load, null);
  const Component = (props: Props): ReactNode => {
    const loaded = useLoadWhile(part, props.open, () => {
      toast.error(failure);
      props.onOpenChange(false);
    });
    if (loaded) return <part.WhenLoaded {...props} />;
    return props.open ? <OpeningSign /> : null;
  };
  return { Component, preload: part.preload };
}

import { QueryClientProvider } from "@tanstack/react-query";
import { createContext, use, useMemo, type ReactNode } from "react";
import { LOCK_TOOLTIP_VIEWER } from "@/components/settings/skill-store/skill-dialog-words";
import { ViewerLock } from "@/components/settings/skill-store/viewer-lock";
import { HostRuntimeContext } from "@/lib/host";
import { queryClient } from "@/lib/query-client";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import type { Environments } from "../../settings/environments";
import { useSettings } from "../../settings/frame";
import { signInBinding } from "./sign-in";

/**
 * The environment whose skills show: the team picked, and the person's own
 * for everything else, since their skills reach each of their computers.
 */
export function environmentOf({
  list,
  selected,
}: Environments): SkillsPickEnvironment | null {
  if (selected?.kind === "team")
    return {
      environmentId: selected.id,
      name: selected.label,
      personal: false,
    };
  const personal = list.find(({ kind }) => kind === "personal");
  return personal === undefined
    ? null
    : { environmentId: personal.id, name: "Personal", personal: true };
}

const EnvironmentContext = createContext<SkillsPickEnvironment | null>(null);

/**
 * What the shared skill hooks read. Every page and sheet has one of its own:
 * a pushed page is not a descendant of the page that pushed it.
 */
export function SkillScope({
  environment,
  children,
}: {
  environment: SkillsPickEnvironment;
  children: ReactNode;
}) {
  const viewer = useIsViewer(environment.environmentId);
  return (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeContext value={signInBinding}>
        <EnvironmentContext value={environment}>
          <ViewerLock value={viewer ? LOCK_TOOLTIP_VIEWER : null}>
            {children}
          </ViewerLock>
        </EnvironmentContext>
      </HostRuntimeContext>
    </QueryClientProvider>
  );
}

/** The person can only look in that environment. */
export function useIsViewer(environmentId: string | null): boolean {
  const { environments } = useSettings();
  return environments.list.some(
    (row) => row.id === environmentId && row.role === "viewer",
  );
}

/** The environment whose skills the page shows. */
export function useSkillEnvironment(): SkillsPickEnvironment {
  const environment = use(EnvironmentContext);
  if (environment === null)
    throw new Error("useSkillEnvironment needs a SkillScope");
  return environment;
}

export interface SkillPages {
  readonly push: (title: string, body: ReactNode) => void;
  readonly present: (
    title: string,
    body: ReactNode,
    detents: "fit" | readonly number[],
  ) => void;
  readonly back: () => void;
}

export function useSkillPages(): SkillPages {
  const { push, present, back } = useSettings();
  const environment = useSkillEnvironment();
  return useMemo(() => {
    const scoped = (body: ReactNode) => (
      <SkillScope environment={environment}>{body}</SkillScope>
    );
    return {
      push: (title, body) => push({ title, body: scoped(body) }),
      present: (title, body, detents) =>
        present({ title, body: scoped(body), detents }),
      back,
    };
  }, [environment, push, present, back]);
}

import type {
  AuthEra,
  RequestContextListener,
} from "@traycer-clients/shared/auth/request-context-provider";
import type { SignInEras } from "@/lib/auth/sign-in-moves";

export type Signal = "change" | "bearer" | "verified";

export function signalSource(identity: string): {
  auth: SignInEras;
  move: (signal: Signal) => void;
} {
  let era: AuthEra = { identity, credentialGeneration: 1 };
  const changes = new Set<RequestContextListener>();
  const bearerRotations = new Set<(bearerChanged: boolean) => void>();
  const verifications = new Set<(nextEra: AuthEra) => void>();
  return {
    auth: {
      currentAuthEra: () => era,
      getRequestContextProvider: () => ({
        onChange: (listener) => {
          changes.add(listener);
          return () => changes.delete(listener);
        },
        onBearerRotated: (listener) => {
          bearerRotations.add(listener);
          return () => bearerRotations.delete(listener);
        },
        onSessionVerified: (listener) => {
          verifications.add(listener);
          return () => verifications.delete(listener);
        },
      }),
    },
    move: (signal) => {
      era = {
        identity,
        credentialGeneration: era.credentialGeneration + 1,
      };
      if (signal === "change") {
        for (const listener of [...changes]) listener(null, era);
      } else if (signal === "bearer") {
        for (const listener of [...bearerRotations]) listener(true);
      } else {
        for (const listener of [...verifications]) listener(era);
      }
    },
  };
}

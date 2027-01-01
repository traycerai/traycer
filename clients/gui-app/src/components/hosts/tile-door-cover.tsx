import { useRegisteringComputer } from "@/stores/host/host-door-state-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTileBodyVisible } from "@/components/epic-canvas/hooks/use-tile-body-visible";
import { HostSignInAgainButton } from "@/components/host/host-sign-in-again";
import { Button } from "@/components/ui/button";
import { useOffersSignInAgain } from "@/hooks/host/use-offers-sign-in-again";
import { useHostBinding } from "@/lib/host";
import { doorCoverCopy } from "@/lib/host/door-cover-copy";
import { retryHostDoor } from "@/lib/host/host-door-retry";
import { appLogger } from "@/lib/logger";
import {
  offersDoorRetry,
  type DoorStateCoverVariant,
} from "@/lib/host/window-narration";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useMarkDrawnDoorCover } from "@/stores/host/drawn-door-cover-store";
import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";

/**
 * The body stays mounted so a draft is kept. Marked drawn only while the body is
 * on screen, so the toast is quiet only while the cover can be seen.
 */
export function TileDoorCoverLayer(props: {
  readonly hostId: string;
  readonly cover: DoorStateCoverVariant;
}): ReactNode {
  const offersSignInAgain = useOffersSignInAgain(
    props.hostId,
    props.cover.kind,
  );
  const registering =
    useRegisteringComputer((id) => id === props.hostId) && offersSignInAgain;
  const copy = doorCoverCopy(props.cover, offersSignInAgain);
  const onScreen = useTileBodyVisible();
  useMarkDrawnDoorCover(onScreen ? props.hostId : null);
  return (
    <div
      data-testid="tile-door-cover"
      data-kind={props.cover.kind}
      className="absolute inset-0 z-10 flex items-center justify-center bg-background p-6"
    >
      <div
        role="status"
        className="flex max-w-sm flex-col items-center gap-2 text-center"
      >
        <p className="text-ui-sm font-medium text-foreground">
          {registering ? (
            <>
              <AgentSpinningDots
                className="mr-2"
                testId={undefined}
                variant={undefined}
              />
              Reconnecting to your computer.
            </>
          ) : (
            copy.title
          )}
        </p>
        {registering ? null : (
          <p className="text-ui-xs text-muted-foreground">{copy.description}</p>
        )}
        <TileDoorCoverAction
          registering={registering}
          hostId={props.hostId}
          cover={props.cover}
          offersSignInAgain={offersSignInAgain}
        />
      </div>
    </div>
  );
}

function TileDoorCoverAction(props: {
  readonly registering: boolean;
  readonly hostId: string;
  readonly cover: DoorStateCoverVariant;
  readonly offersSignInAgain: boolean;
}): ReactNode {
  const { hostTokens } = useRunnerHost();
  const hostBinding = useHostBinding();
  const queryClient = useQueryClient();
  const { cover } = props;
  if (offersDoorRetry(cover)) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-2"
        onClick={() => {
          // The reconnect already ran; the cover stays up until an open is admitted.
          retryHostDoor(cover.hostId, hostTokens).catch(() => {
            appLogger.warn("[host-door] retry token refresh failed", {
              hostId: cover.hostId,
            });
          });
        }}
      >
        Retry
      </Button>
    );
  }
  if (
    hostBinding === null ||
    (cover.kind !== "team-membership-required" && !props.offersSignInAgain)
  ) {
    return null;
  }
  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
      {props.offersSignInAgain && !props.registering ? (
        <HostSignInAgainButton computerId={props.hostId} />
      ) : null}
      <Button
        type="button"
        size="sm"
        variant={props.offersSignInAgain ? "outline" : "default"}
        onClick={() => {
          void useSignOutConfirmStore
            .getState()
            .signOut(queryClient, hostBinding.auth.prepareSignOut());
        }}
      >
        Switch account
      </Button>
    </div>
  );
}

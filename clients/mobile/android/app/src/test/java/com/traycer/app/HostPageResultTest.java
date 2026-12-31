package com.traycer.app;

import static org.junit.Assert.assertEquals;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class HostPageResultTest {
    @Test
    public void mismatchedCloseAndTimeoutAreSilentEndsAndNullIsFailure() {
        List<String> results = new ArrayList<>();
        new HostPageResult("view-1", results::add).onActivityResult("view-2", "host-closed");
        new HostPageResult("view-3", results::add).onTimeout();
        new HostPageResult("view-4", results::add).onActivityResult("view-4", null);
        assertEquals(List.of("ended", "ended", "failed"), results);
    }

    @Test
    public void firstActivityResultOrTimeoutWinsInEitherOrderForEveryCloseReason() {
        String[] reasons = {"dismissed", "background", "host-closed", "failed", "first-load-failed"};
        for (String reason : reasons) {
            List<String> resultBeforeTimeout = new ArrayList<>();
            HostPageResult activityFirst = new HostPageResult("view-a", resultBeforeTimeout::add);
            activityFirst.onActivityResult("view-a", reason);
            activityFirst.onTimeout();
            assertEquals(List.of(reason), resultBeforeTimeout);

            List<String> timeoutBeforeResult = new ArrayList<>();
            HostPageResult timeoutFirst = new HostPageResult("view-b", timeoutBeforeResult::add);
            timeoutFirst.onTimeout();
            timeoutFirst.onActivityResult("view-b", reason);
            assertEquals(List.of("ended"), timeoutBeforeResult);
        }
    }

    @Test
    public void openingNavigationFailureIsSpecificOnlyBeforeCommitAndWithoutReplacement() {
        HostPageNavigation navigation = new HostPageNavigation("http://localhost:5173/");
        navigation.started();
        assertEquals("first-load-failed", navigation.failure("http://localhost:5173/", false));
        assertEquals("failed", navigation.failure("http://localhost:5173/next", false));
        assertEquals("failed", navigation.failure("http://localhost:5173/", true));

        navigation.committed();
        assertEquals(null, navigation.failure("http://localhost:5173/next", false));
    }

    @Test
    public void secondMainNavigationIsNotTheOpeningFailure() {
        HostPageNavigation navigation = new HostPageNavigation("http://localhost:5173/");
        navigation.started();
        navigation.started();
        assertEquals("failed", navigation.failure("http://localhost:5173/", false));
    }

    @Test
    public void aFinishedProvisionalLoadMakesTheNextFailureGeneric() {
        HostPageNavigation navigation = new HostPageNavigation("http://localhost:5173/");
        navigation.started();
        navigation.finished();
        assertEquals("failed", navigation.failure("http://localhost:5173/", false));
        navigation.started();
        assertEquals("failed", navigation.failure("http://localhost:5173/", false));
    }

    @Test
    public void failureAfterCommittedAndFinishedDocumentIsLeftToThePage() {
        HostPageNavigation navigation = new HostPageNavigation("http://localhost:5173/");
        navigation.started();
        navigation.committed();
        navigation.finished();
        assertEquals(null, navigation.failure("http://localhost:5173/", false));
    }
}

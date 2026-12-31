package com.traycer.app;

import static org.junit.Assert.assertEquals;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class HostPageResultTest {
    private static final boolean RESULT_OK = true;
    private static final boolean RESULT_CANCELED = false;

    @Test
    public void onlyMatchingSuccessfulResultsWithReasonsCanFinishNormally() {
        List<String> results = new ArrayList<>();
        new HostPageResult("view-1", results::add)
                .onActivityResult(RESULT_CANCELED, null, null);
        new HostPageResult("view-2", results::add)
                .onActivityResult(RESULT_CANCELED, "view-2", "failed");
        new HostPageResult("view-3", results::add)
                .onActivityResult(RESULT_CANCELED, "view-3", "host-closed");
        new HostPageResult("view-4a", results::add)
                .onActivityResult(RESULT_OK, null, null);
        new HostPageResult("view-4", results::add)
                .onActivityResult(RESULT_OK, null, "host-closed");
        new HostPageResult("view-5", results::add)
                .onActivityResult(RESULT_OK, "view-5", null);
        new HostPageResult("view-6", results::add)
                .onActivityResult(RESULT_OK, "other-view", "host-closed");
        assertEquals(List.of("ended", "ended", "ended", "ended", "ended", "ended", "ended"), results);
    }

    @Test
    public void failureBeforeRelaunchKeepsFailureOnce() {
        List<String> results = new ArrayList<>();
        HostPageResult failureFirst = new HostPageResult("view-failure", results::add);
        failureFirst.onActivityResult(RESULT_OK, "view-failure", "failed");
        failureFirst.onActivityResult(RESULT_CANCELED, null, null);
        assertEquals(List.of("failed"), results);
    }

    @Test
    public void cancellationBeforeLateFailureKeepsEndedOnce() {
        List<String> results = new ArrayList<>();
        HostPageResult result = new HostPageResult("view-1", results::add);
        result.onActivityResult(RESULT_CANCELED, null, null);
        result.onActivityResult(RESULT_OK, "view-1", "failed");
        assertEquals(List.of("ended"), results);
    }

    @Test
    public void firstActivityResultOrTimeoutWinsInEitherOrderForEveryCloseReason() {
        String[] reasons = {"dismissed", "background", "host-closed", "failed", "first-load-failed"};
        for (String reason : reasons) {
            List<String> resultBeforeTimeout = new ArrayList<>();
            HostPageResult activityFirst = new HostPageResult("view-a", resultBeforeTimeout::add);
            activityFirst.onActivityResult(RESULT_OK, "view-a", reason);
            activityFirst.onTimeout();
            assertEquals(List.of(reason), resultBeforeTimeout);

            List<String> timeoutBeforeResult = new ArrayList<>();
            HostPageResult timeoutFirst = new HostPageResult("view-b", timeoutBeforeResult::add);
            timeoutFirst.onTimeout();
            timeoutFirst.onActivityResult(RESULT_OK, "view-b", reason);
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

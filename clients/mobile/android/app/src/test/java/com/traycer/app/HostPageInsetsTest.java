package com.traycer.app;

import static org.junit.Assert.assertEquals;

import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import androidx.activity.ComponentActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

/**
 * Where a host page view puts the page: inset from the bars on Android 16,
 * which draws every app under them, and laid out as before on Android 14.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 36)
public class HostPageInsetsTest {
    @Test
    public void keepsThePageClearOfTheBarsTheCutoutAndTheKeyboard() {
        FrameLayout frame = HostPageActivity.pageFrame(RuntimeEnvironment.getApplication());

        ViewCompat.dispatchApplyWindowInsets(frame, new WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 63, 0, 0))
            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, 48))
            .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.of(90, 0, 0, 0))
            .build());
        assertPadding(frame, 90, 63, 0, 48);

        ViewCompat.dispatchApplyWindowInsets(frame, new WindowInsetsCompat.Builder()
            .setInsets(WindowInsetsCompat.Type.statusBars(), Insets.of(0, 63, 0, 0))
            .setInsets(WindowInsetsCompat.Type.navigationBars(), Insets.of(0, 0, 0, 48))
            .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, 720))
            .build());
        assertPadding(frame, 0, 63, 0, 720);
    }

    @Test
    @Config(sdk = 34)
    public void leavesTheBarsAndTheLayoutOfOlderAndroidAsTheyWere() {
        ComponentActivity activity = Robolectric.buildActivity(ComponentActivity.class).setup().get();
        Window window = activity.getWindow();
        int statusBar = window.getStatusBarColor();
        int navigationBar = window.getNavigationBarColor();

        HostPageActivity.layOutWindow(activity);

        assertEquals("status bar", statusBar, window.getStatusBarColor());
        assertEquals("navigation bar", navigationBar, window.getNavigationBarColor());
        assertEquals(
            "cutout",
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT,
            window.getAttributes().layoutInDisplayCutoutMode);
    }

    private static void assertPadding(FrameLayout frame, int left, int top, int right, int bottom) {
        assertEquals("left", left, frame.getPaddingLeft());
        assertEquals("top", top, frame.getPaddingTop());
        assertEquals("right", right, frame.getPaddingRight());
        assertEquals("bottom", bottom, frame.getPaddingBottom());
    }
}

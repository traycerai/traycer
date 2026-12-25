package com.traycer.app;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The clipboard's text, for Paste on a remote browser field (see
 * src/clipboard-text.ts). The WebView refuses every page clipboard read, so
 * the page cannot read it itself.
 *
 * Text only: an item holding a URI or an intent reads as "", like an empty
 * clipboard. Coercing one to text would open its provider's stream, or paste
 * the URI or the serialized intent into the page.
 */
@CapacitorPlugin(name = "ClipboardText")
public class ClipboardTextPlugin extends Plugin {

    @PluginMethod
    public void read(PluginCall call) {
        // The UI thread: an older Android builds the ClipboardManager's handler
        // on the calling thread, and the plugin thread has no looper.
        getActivity().runOnUiThread(() -> {
            try {
                ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
                ClipData clip = clipboard == null ? null : clipboard.getPrimaryClip();
                CharSequence text = clip == null || clip.getItemCount() == 0 ? null : clip.getItemAt(0).getText();
                JSObject result = new JSObject();
                result.put("text", text == null ? "" : text.toString());
                call.resolve(result);
            } catch (RuntimeException error) {
                call.reject("Could not read the clipboard", error);
            }
        });
    }
}

package io.github.jens0606.readaloud;

import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {

    private static long lastRestart;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Android has rebuilt the screen (it had closed the app in the background): the file or
        // link the app was once opened with was added then, and must not be added a second time.
        if (savedInstanceState != null && getIntent() != null) getIntent().putExtra(IncomingPlugin.HANDLED, true);
        registerPlugin(PrepPlugin.class);
        registerPlugin(FilesPlugin.class);
        registerPlugin(MediaPlugin.class);
        registerPlugin(IncomingPlugin.class);
        super.onCreate(savedInstanceState);
        Bridge bridge = getBridge();
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            /**
             * Android can kill the part of the app that draws the screen (for
             * example when memory is short). Without this the whole app would
             * close. Instead the screen is started afresh; the reading position,
             * highlights and prepared audio are all stored, and background
             * preparation (which runs outside the screen layer) is not affected.
             */
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.w("ReadAloud", "The screen layer stopped (crashed=" + detail.didCrash() + "); restarting it");
                long now = System.currentTimeMillis();
                boolean again = now - lastRestart < 10_000; // avoid a restart loop
                lastRestart = now;
                runOnUiThread(() -> {
                    if (!again) {
                        Intent i = getPackageManager().getLaunchIntentForPackage(getPackageName());
                        if (i != null) {
                            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
                            startActivity(i);
                        }
                    }
                    finish();
                });
                return true;
            }
        });
    }
}

package io.github.jens0606.readaloud;

import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KokoroNativePlugin.class);
        super.onCreate(savedInstanceState);
        Bridge bridge = getBridge();
        // Serve the app with cross-origin isolation headers so the voice
        // engine may use several processor cores (SharedArrayBuffer).
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse res = super.shouldInterceptRequest(view, request);
                if (res != null) {
                    Map<String, String> headers = res.getResponseHeaders() == null
                        ? new HashMap<>()
                        : new HashMap<>(res.getResponseHeaders());
                    headers.put("Cross-Origin-Opener-Policy", "same-origin");
                    headers.put("Cross-Origin-Embedder-Policy", "require-corp");
                    headers.put("Cross-Origin-Resource-Policy", "cross-origin");
                    res.setResponseHeaders(headers);
                }
                return res;
            }
        });
    }
}

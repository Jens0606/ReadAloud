package io.github.jens0606.readaloud;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Connects the reader to the controls outside the app (lock screen,
 * notification, headphone buttons); see {@link PlaybackService}.
 */
@CapacitorPlugin(name = "ReadAloudMedia")
public class MediaPlugin extends Plugin implements PlaybackService.ActionListener {

    @Override
    public void load() {
        PlaybackService.setListener(this);
    }

    /** What is being read and whether it is playing. The controls appear with the first play. */
    @PluginMethod
    public void update(PluginCall call) {
        PlaybackService.update(getContext(), call.getString("title", ""), call.getString("subtitle", ""),
            Boolean.TRUE.equals(call.getBoolean("playing", false)));
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        PlaybackService.stop(getContext());
        call.resolve();
    }

    @Override
    public void onAction(String action) {
        JSObject o = new JSObject();
        o.put("action", action);
        notifyListeners("mediaAction", o);
    }

    @Override
    protected void handleOnDestroy() {
        PlaybackService.setListener(null);
        PlaybackService.stop(getContext());
    }
}

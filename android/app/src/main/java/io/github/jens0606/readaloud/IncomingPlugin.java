package io.github.jens0606.readaloud;

import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Environment;
import android.provider.OpenableColumns;
import android.util.Log;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;

/**
 * What other apps hand to ReadAloud: a file opened with "Open with", files or
 * text sent with "Share". Each file is copied into the app's own cache at once
 * (the permission to read it does not last), and the screen layer collects the
 * copies from there.
 */
@CapacitorPlugin(name = "ReadAloudIncoming")
public class IncomingPlugin extends Plugin {

    /** Marks an intent whose contents have been taken, so that it is not taken again. */
    static final String HANDLED = "io.github.jens0606.readaloud.HANDLED";
    /** Larger files are not copied: they would not be documents to read. */
    private static final long MAX_BYTES = 400L * 1024 * 1024;
    private static final int MAX_FILES = 60;

    private final ExecutorService io = SafeExecutor.single();
    private final List<JSObject> batches = new ArrayList<>();
    private int counter;

    private File dir() {
        File d = new File(getContext().getCacheDir(), "incoming");
        d.mkdirs();
        return d;
    }

    @Override
    public void load() {
        // Copies left behind by an earlier run of the app are of no use any more.
        io.execute(() -> {
            File[] old = dir().listFiles();
            if (old != null) for (File f : old) f.delete();
            // Photos taken for "Scan pages" are kept inside the documents made from them;
            // the camera's own temporary copies are removed after a day.
            File shots = getContext().getExternalFilesDir(Environment.DIRECTORY_PICTURES);
            File[] taken = shots == null ? null : shots.listFiles();
            long dayAgo = System.currentTimeMillis() - 24L * 3600 * 1000;
            if (taken != null) {
                for (File f : taken) if (f.getName().startsWith("JPEG_") && f.getName().endsWith(".jpg") && f.lastModified() < dayAgo) f.delete();
            }
        });
        accept(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        accept(intent);
    }

    /** What the intent carries, when it is one of the kinds this app receives. */
    static final class Parcel {
        final List<Uri> uris = new ArrayList<>();
        String text;
        String subject;
        String type;
    }

    @SuppressWarnings("deprecation")
    static Parcel read(Intent intent) {
        if (intent == null) return null;
        String action = intent.getAction();
        Parcel p = new Parcel();
        p.type = intent.getType();
        if (Intent.ACTION_VIEW.equals(action)) {
            if (intent.getData() != null) p.uris.add(intent.getData());
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) p.uris.add(u);
            CharSequence t = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            if (t != null) p.text = t.toString();
            p.subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) for (Uri u : list) if (u != null) p.uris.add(u);
        } else {
            return null;
        }
        // Only files handed over through Android's sharing are read (never a bare path on the tablet).
        p.uris.removeIf(u -> !ContentResolver.SCHEME_CONTENT.equals(u.getScheme()));
        return p.uris.isEmpty() && (p.text == null || p.text.trim().isEmpty()) ? null : p;
    }

    private void accept(Intent intent) {
        if (intent == null) return;
        // Coming back to the app from the list of recent apps must not add the same thing again.
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        if (intent.getBooleanExtra(HANDLED, false)) return;
        Parcel p;
        try {
            p = read(intent);
        } catch (RuntimeException e) {
            Log.w("ReadAloud", "Could not read what was shared", e);
            return;
        }
        if (p == null) return;
        intent.putExtra(HANDLED, true);
        io.execute(() -> receive(p));
    }

    private void receive(Parcel p) {
        ContentResolver cr = getContext().getContentResolver();
        JSArray files = new JSArray();
        int failed = 0;
        for (Uri uri : p.uris) {
            if (files.length() >= MAX_FILES) {
                failed++;
                continue;
            }
            File copy = new File(dir(), "in" + (++counter) + "-" + System.currentTimeMillis());
            try (InputStream in = cr.openInputStream(uri); OutputStream out = new FileOutputStream(copy)) {
                if (in == null) throw new IllegalStateException("not readable");
                byte[] buf = new byte[1 << 16];
                long total = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_BYTES) throw new IllegalStateException("too large");
                    out.write(buf, 0, n);
                }
                JSObject f = new JSObject();
                f.put("path", copy.getAbsolutePath());
                f.put("name", nameOf(cr, uri));
                String mime = cr.getType(uri);
                f.put("mime", mime != null ? mime : p.type != null && !p.type.contains("*") ? p.type : "");
                f.put("size", total);
                files.put(f);
            } catch (Exception e) {
                Log.w("ReadAloud", "A shared file could not be read: " + e);
                copy.delete();
                failed++;
            }
        }
        JSObject batch = new JSObject();
        batch.put("files", files);
        batch.put("failed", failed);
        if (p.text != null) batch.put("text", p.text.length() > 2_000_000 ? p.text.substring(0, 2_000_000) : p.text);
        if (p.subject != null) batch.put("subject", p.subject);
        synchronized (batches) {
            batches.add(batch);
        }
        // Kept until the screen layer is listening (the app may only just be starting).
        notifyListeners("incoming", new JSObject(), true);
    }

    private static String nameOf(ContentResolver cr, Uri uri) {
        try (Cursor c = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (RuntimeException e) {
            // some apps do not tell the name
        }
        String last = uri.getLastPathSegment();
        return last == null ? "" : last.substring(last.lastIndexOf('/') + 1);
    }

    /** Hands over everything received since the last call. */
    @PluginMethod
    public void take(PluginCall call) {
        JSArray out = new JSArray();
        synchronized (batches) {
            for (JSObject b : batches) out.put(b);
            batches.clear();
        }
        JSObject r = new JSObject();
        r.put("batches", out);
        call.resolve(r);
    }

    /** The copies have been read: remove them. */
    @PluginMethod
    public void done(PluginCall call) {
        JSArray paths = call.getArray("paths", new JSArray());
        io.execute(() -> {
            File dir = dir();
            for (int i = 0; i < paths.length(); i++) {
                File f = new File(paths.optString(i, ""));
                // Only this plugin's own copies are ever removed.
                if (dir.equals(f.getParentFile())) f.delete();
            }
            call.resolve();
        });
    }
}

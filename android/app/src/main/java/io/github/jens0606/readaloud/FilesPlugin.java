package io.github.jens0606.readaloud;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Saves exported files (PDF with highlights, notes) to Downloads and shares them. */
@CapacitorPlugin(name = "ReadAloudFiles")
public class FilesPlugin extends Plugin {

    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private File exportFile(String name) {
        File dir = new File(getContext().getCacheDir(), "exports");
        dir.mkdirs();
        return new File(dir, name == null ? "export" : name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_"));
    }

    /** Receives a file from the web layer in pieces. */
    @PluginMethod
    public void write(PluginCall call) {
        io.execute(() -> {
            try {
                File f = exportFile(call.getString("name"));
                boolean append = Boolean.TRUE.equals(call.getBoolean("append", false));
                byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
                try (FileOutputStream o = new FileOutputStream(f, append)) {
                    o.write(data);
                }
                JSObject r = new JSObject();
                r.put("bytes", f.length());
                call.resolve(r);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    /** Copies the file into Downloads/ReadAloud, where the Files app shows it. */
    private Uri toDownloads(File src, String displayName, String mime) throws Exception {
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, displayName);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ReadAloud");
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IllegalStateException("The tablet did not allow saving the file");
        try (InputStream in = new FileInputStream(src); OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new IllegalStateException("The file could not be written");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        } catch (Exception e) {
            cr.delete(uri, null, null);
            throw e;
        }
        ContentValues done = new ContentValues();
        done.put(MediaStore.MediaColumns.IS_PENDING, 0);
        cr.update(uri, done, null, null);
        return uri;
    }

    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        io.execute(() -> {
            try {
                File f = exportFile(call.getString("name"));
                if (!f.isFile()) throw new IllegalStateException("Nothing to save");
                Uri uri = toDownloads(f, call.getString("displayName", f.getName()), call.getString("mime", "application/octet-stream"));
                f.delete();
                JSObject r = new JSObject();
                r.put("location", "Downloads › ReadAloud (in the My Files app)");
                r.put("uri", uri.toString());
                call.resolve(r);
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }

    @PluginMethod
    public void share(PluginCall call) {
        io.execute(() -> {
            try {
                File f = exportFile(call.getString("name"));
                if (!f.isFile()) throw new IllegalStateException("Nothing to share");
                String mime = call.getString("mime", "application/octet-stream");
                Uri uri = toDownloads(f, call.getString("name", f.getName()), mime);
                f.delete();
                Intent send = new Intent(Intent.ACTION_SEND);
                send.setType(mime);
                send.putExtra(Intent.EXTRA_STREAM, uri);
                send.putExtra(Intent.EXTRA_SUBJECT, call.getString("title", "ReadAloud"));
                send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                Intent chooser = Intent.createChooser(send, "Share");
                chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(chooser);
                        call.resolve();
                    } catch (RuntimeException e) {
                        call.reject("No app is available to share with");
                    }
                });
            } catch (Exception e) {
                call.reject(String.valueOf(e.getMessage()));
            }
        });
    }
}

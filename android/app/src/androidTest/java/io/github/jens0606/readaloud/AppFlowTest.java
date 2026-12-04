package io.github.jens0606.readaloud;

import static org.junit.Assert.*;

import android.Manifest;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.rule.GrantPermissionRule;
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry;
import androidx.test.runner.lifecycle.Stage;
import io.github.jens0606.readaloud.prep.PrepCore;
import java.util.Collection;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Drives the real app (its screens run in the system WebView) from adding a
 * PDF to listening to it with a natural voice, then checks export and that
 * the app survives its screen layer crashing.
 */
@RunWith(AndroidJUnit4.class)
@org.junit.FixMethodOrder(org.junit.runners.MethodSorters.NAME_ASCENDING)
public class AppFlowTest {

    private static final String PDF_BASE64 = "JVBERi0xLjQKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoXChhbm9ueW1vdXNcKSkgL0NyZWF0aW9uRGF0ZSAoRDoyMDI2MTIwMzIwNDYwMyswMCcwMCcpIC9DcmVhdG9yIChcKHVuc3BlY2lmaWVkXCkpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoRDoyMDI2MTIwMzIwNDYwMyswMCcwMCcpIC9Qcm9kdWNlciAoUmVwb3J0TGFiIFBERiBMaWJyYXJ5IC0gXChvcGVuc291cmNlXCkpIAogIC9TdWJqZWN0IChcKHVuc3BlY2lmaWVkXCkpIC9UaXRsZSAoQXBwIFRlc3QgTWVtbykgL1RyYXBwZWQgL0ZhbHNlCj4+CmVuZG9iago3IDAgb2JqCjw8Ci9Db3VudCAxIC9LaWRzIFsgNCAwIFIgXSAvVHlwZSAvUGFnZXMKPj4KZW5kb2JqCjggMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggMjYxCj4+CnN0cmVhbQpHYXQ9YjV1LDxPJjRRPVJgRXJaU1A7LEBHUVBAN0MoLkU6cUpcIlFpJyJiU1ZXT0hOJytzXjlAS0xXNm5POG8qPDshWkpNXkBmOW5FVyZFTiRYU0goZHQiKFtedCQvbmNfISJLPVtVMz5cXlEzYWw9bEE9USJLN2dWbmxcOig/QHJMWzNPbnAvazMoayJqYW1uUWYqKVdlVklTdEknOWI1SW9iM0NMImIrQW1DRDRGTVUrZzpIXiZdQ1lzMWMvNHJOLUtETlRqSXIoPS4sTDVsI1pUWUNCJiFPaixSNi4tKVFAZ1lgbi8sQnJBKSU9JD9APkBjQDVlP0JdITMtUGRTUj9kfj5lbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMTAyIDAwMDAwIG4gCjAwMDAwMDAyMDkgMDAwMDAgbiAKMDAwMDAwMDMyMSAwMDAwMCBuIAowMDAwMDAwNTI0IDAwMDAwIG4gCjAwMDAwMDA1OTIgMDAwMDAgbiAKMDAwMDAwMDg3MiAwMDAwMCBuIAowMDAwMDAwOTMxIDAwMDAwIG4gCnRyYWlsZXIKPDwKL0lEIApbPDFiYWU0ODA5NzQ0NjhjYmQyNzc0MjdjZTQ3YjFmNTBhPjwxYmFlNDgwOTc0NDY4Y2JkMjc3NDI3Y2U0N2IxZjUwYT5dCiUgUmVwb3J0TGFiIGdlbmVyYXRlZCBQREYgZG9jdW1lbnQgLS0gZGlnZXN0IChvcGVuc291cmNlKQoKL0luZm8gNiAwIFIKL1Jvb3QgNSAwIFIKL1NpemUgOQo+PgpzdGFydHhyZWYKMTI4MgolJUVPRgo=";

    private static final String PDF2_BASE64 = "JVBERi0xLjQKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoXChhbm9ueW1vdXNcKSkgL0NyZWF0aW9uRGF0ZSAoRDoyMDI2MTIwMzIxMTYyOCswMCcwMCcpIC9DcmVhdG9yIChcKHVuc3BlY2lmaWVkXCkpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoRDoyMDI2MTIwMzIxMTYyOCswMCcwMCcpIC9Qcm9kdWNlciAoUmVwb3J0TGFiIFBERiBMaWJyYXJ5IC0gXChvcGVuc291cmNlXCkpIAogIC9TdWJqZWN0IChcKHVuc3BlY2lmaWVkXCkpIC9UaXRsZSAoTGl2ZSBSZWFkaW5nIE1lbW8pIC9UcmFwcGVkIC9GYWxzZQo+PgplbmRvYmoKNyAwIG9iago8PAovQ291bnQgMSAvS2lkcyBbIDQgMCBSIF0gL1R5cGUgL1BhZ2VzCj4+CmVuZG9iago4IDAgb2JqCjw8Ci9GaWx0ZXIgWyAvQVNDSUk4NURlY29kZSAvRmxhdGVEZWNvZGUgXSAvTGVuZ3RoIDQxMAo+PgpzdHJlYW0KR2F0PWYwaSxcQCY7QmxWTURrVGhNKm4hJCQ3W1NZO0JaW1pScDhpaWEiRTQ0T0ZQVHE3N10qSFdOdFUkbih0Yig1ImlpLEFEJEpsXEJmLW0tbTk3Ny0wLmJET0tHYjJVNXFpbz0zYWFnQjJZUGksJVV1ZUU9ZVFnQF4jXURhMlhRUC0nN0JALlM2TCwoRyI7VD86WWdiPGBpO2YvczNnbF06J3AlXVJJbUgydWdsQ2B1JC5gIjdcKW1nQ1pRSSlEdWUiTW1dbUYpP2pINFRiXldxIiZ1LCgnbU9dIkRwYGtnO00hN0UwMjwvIVtxPz5lJkkqKFxHLk0raF87UlpJP3E9WmxGXy5PbjZMQilyZHU2QW4vcGg+JkJBJzFkRTJkVE8zIWplcWNIaC9qVkdFOChjcXBxQUJmbVZXXTpwSmtuRV9EQE4zWWAnV2pETHJAKy8hPVtCaEchaGU0LXJdOilMZGgoP25uVm06Wi5ZIV9GbFZAO0A7VmIlUjRtMUd1YSFgLilWZ1E9Z25GaS5RLTZzazFJX1Jvfj5lbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMTAyIDAwMDAwIG4gCjAwMDAwMDAyMDkgMDAwMDAgbiAKMDAwMDAwMDMyMSAwMDAwMCBuIAowMDAwMDAwNTI0IDAwMDAwIG4gCjAwMDAwMDA1OTIgMDAwMDAgbiAKMDAwMDAwMDg3NiAwMDAwMCBuIAowMDAwMDAwOTM1IDAwMDAwIG4gCnRyYWlsZXIKPDwKL0lEIApbPDg2MTQwODA0ZWVlNzg4NDIzZTdjYTk1ZTM4NGE5ZmRjPjw4NjE0MDgwNGVlZTc4ODQyM2U3Y2E5NWUzODRhOWZkYz5dCiUgUmVwb3J0TGFiIGdlbmVyYXRlZCBQREYgZG9jdW1lbnQgLS0gZGlnZXN0IChvcGVuc291cmNlKQoKL0luZm8gNiAwIFIKL1Jvb3QgNSAwIFIKL1NpemUgOQo+PgpzdGFydHhyZWYKMTQzNQolJUVPRgo=";

    @Rule
    public GrantPermissionRule notifications = GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS);

    private MainActivity current() {
        final MainActivity[] out = new MainActivity[1];
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            Collection<Activity> resumed = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED);
            for (Activity a : resumed) if (a instanceof MainActivity) out[0] = (MainActivity) a;
        });
        return out[0];
    }

    /** Runs JavaScript in the app's WebView and returns its (JSON) result. */
    private String eval(String js) throws Exception {
        final String[] out = new String[1];
        CountDownLatch latch = new CountDownLatch(1);
        MainActivity a = current();
        if (a == null) return null;
        a.runOnUiThread(() -> {
            WebView w = a.getBridge().getWebView();
            w.evaluateJavascript("(function(){try{" + js + "}catch(e){return 'JSERR '+e.message}})()", v -> {
                out[0] = v;
                latch.countDown();
            });
        });
        return latch.await(20, TimeUnit.SECONDS) ? out[0] : null;
    }

    /** Waits until the JavaScript expression is truthy; returns its last value. */
    private String waitFor(String what, String expr, long timeoutMs) throws Exception {
        long end = System.currentTimeMillis() + timeoutMs;
        String v = null;
        while (System.currentTimeMillis() < end) {
            v = eval("var r=(" + expr + ");return r?(typeof r==='string'?r:JSON.stringify(r)):null;");
            if (v != null && !"null".equals(v) && !v.contains("JSERR")) return decode(v);
            Thread.sleep(500);
        }
        String page = eval("return document.body?document.body.innerText.slice(0,600):'no body'");
        fail("Timed out waiting for " + what + " (last: " + v + "). Screen shows: " + page);
        return null;
    }

    private void click(String selector) throws Exception {
        String r = eval("var e=document.querySelector(" + quote(selector) + ");if(!e)return 'missing';e.click();return 'ok';");
        assertEquals("click " + selector, "\"ok\"", r);
    }

    private void addPdf(String base64, String name) throws Exception {
        eval("var b=atob('" + base64 + "');var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);"
            + "var f=new File([u],'" + name + "',{type:'application/pdf'});var dt=new DataTransfer();dt.items.add(f);"
            + "var inp=document.querySelector('input[type=file]');inp.files=dt.files;inp.dispatchEvent(new Event('change'));return 'ok';");
    }

    /** Taps (as a real tap would, with coordinates) the first element matching the selector that is on screen. */
    private void tapVisible(String selector) throws Exception {
        String r = eval("var els=document.querySelectorAll(" + quote(selector) + ");for(var i=0;i<els.length;i++){var b=els[i].getBoundingClientRect();"
            + "if(b.top>90&&b.bottom<innerHeight-190&&b.width>30){els[i].dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:b.left+Math.min(20,b.width/2),clientY:b.top+b.height/2}));return 'ok';}}return 'none';");
        assertEquals("tap " + selector, "\"ok\"", r);
    }

    /** A new document opens as text; this waits for the reader and brings up the real pages. */
    private void showPages() throws Exception {
        waitFor("the document", "document.querySelector('.reader-text .s, .pv-page')", 60_000);
        eval("if(!document.querySelector('.pv-page')){var b=document.querySelector('.topbar [aria-label=\"Switch to page view\"]');if(b)b.click();}return 1;");
        waitFor("the PDF page to be drawn", "document.querySelector('.pv-page.drawn canvas') && document.querySelector('.pv-page.drawn canvas').width", 60_000);
    }

    /** Whether the tablet's status bar (clock, battery) is showing. */
    private boolean statusBarVisible() {
        final boolean[] out = { true };
        MainActivity a = current();
        if (a == null) return true;
        InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
            android.view.WindowInsets in = a.getWindow().getDecorView().getRootWindowInsets();
            out[0] = in == null || in.isVisible(android.view.WindowInsets.Type.statusBars());
        });
        return out[0];
    }

    private static String quote(String s) {
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    @Test
    public void a_addPdf_prepareAudio_listen_highlight_export_andSurviveACrash() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            // ---- the app starts and is the native app, with its plugins ----
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            assertEquals("true", eval("return window.Capacitor.isNativePlatform()"));
            eval("window.__dev=null;window.Capacitor.Plugins.ReadAloudPrep.device().then(function(d){window.__dev=d})");
            String dev = waitFor("the native plugin", "window.__dev", 15_000);
            System.out.println("READALOUD device: " + dev);
            assertTrue(dev.contains("cores"));
            System.out.println("READALOUD webview: " + eval("return navigator.userAgent"));

            // ---- add a PDF ----
            addPdf(PDF_BASE64, "apptest.pdf");
            waitFor("the document card", "document.querySelector('.card .card-title') && document.querySelector('.card .card-title').textContent", 60_000);

            // ---- choose Emma: the voice downloads natively, then preparation starts ----
            waitFor("the prepare button", "document.querySelector('.card .prep button')", 15_000);
            click(".card .prep button");
            waitFor("the voice list", "[].some.call(document.querySelectorAll('dialog .voice-row'),function(r){return /Emma/.test(r.textContent)})", 30_000);
            eval("[].forEach.call(document.querySelectorAll('dialog .voice-row'),function(r){if(/Emma/.test(r.textContent)){var b=r.querySelector('button');if(b)b.click();}});return 1;");
            waitFor("the voice download to finish", "!document.querySelector('dialog')", 600_000);
            String ready = waitFor("the audio to be prepared", "/Audio ready/.test(document.querySelector('.card .prep').textContent) && document.querySelector('.card .prep').textContent", 420_000);
            System.out.println("READALOUD card: " + ready);
            PrepCore.Status st = Prep.get(current()).core.statuses().get(0);
            assertEquals("done", st.state);
            // The background service was running with its progress notification.
            android.app.NotificationManager nm = (android.app.NotificationManager) current().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
            boolean shown = false;
            for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications()) shown |= n.getId() == 41;
            System.out.println("READALOUD service notification shown: " + shown);
            assertTrue("the preparation service showed its notification", shown);
            System.out.println("READALOUD job: " + st.done + "/" + st.total + " rtf " + st.rtf + " threads " + st.threads);

            // ---- open it: a new document is shown as text with bionic reading (bold word starts) ----
            click(".card .card-title");
            String opened = waitFor("the document as text", "(function(){var t=document.querySelector('.reader-text');"
                + "return t&&t.querySelectorAll('.s').length?('bold:'+t.querySelectorAll('b').length+' first:'+t.querySelector('.s').innerHTML.slice(0,40)):null})()", 60_000);
            System.out.println("READALOUD new document: " + opened);
            assertTrue("bionic reading is on for a new document: " + opened, opened.matches("bold:[1-9].*"));
            // ---- the real PDF pages are one tap away, and are drawn ----
            showPages();
            waitFor("the audio bar", "!!document.querySelector('.player')", 10_000);

            // ---- listen: the stored clips play one after another ----
            // (make sure the natural voices are the active engine)
            click("[aria-label='Reading settings']");
            waitFor("settings", "document.querySelector('.sheet input[name=engine][value=builtin]')", 10_000);
            click(".sheet input[name=engine][value=builtin]");
            click(".sheet [aria-label='Close']");
            click(".play-btn");
            waitFor("playback to start", "document.querySelector('.play-btn').getAttribute('aria-label')==='Pause'", 30_000);
            String first = eval("return document.querySelector('.seek').value");
            waitFor("the reading highlight on the page", "document.querySelector('.pv-tts-s')", 20_000);
            waitFor("the next sentence to be reached (the clip played to its end)",
                "Number(document.querySelector('.seek').value) > Number(" + first + ") + 1", 90_000);
            String word = eval("return document.querySelector('.pv-tts-w') ? 'word' : 'none'");
            System.out.println("READALOUD playing; word highlight: " + word + "; status: " + eval("return document.querySelector('.player-status').textContent"));
            assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));
            click(".play-btn");

            // ---- highlight a sentence on the page and export the PDF with it ----
            tapVisible(".pv-page.drawn .pv-text span");
            waitFor("the highlight popup", "(function(){var p=document.querySelector('.ann-pop');return p&&!p.hidden})()", 10_000);
            click(".ann-pop .ann-dot[aria-label='Yellow highlight']");
            waitFor("the highlight on the page", "document.querySelectorAll('.pv-ann.c-ffe45c').length", 10_000);
            click(".icon-btn.with-count");
            waitFor("the notes panel", "document.querySelector('.notes-open .note .note-quote') && document.querySelector('.notes-open .note .note-quote').textContent", 10_000);
            click(".notes-pair .btn.primary");
            String toast = waitFor("the exported PDF to be saved", "[].map.call(document.querySelectorAll('.toast'),function(t){return t.textContent}).filter(function(t){return /Saved/.test(t)})[0]", 60_000);
            System.out.println("READALOUD pdf export: " + toast);
            assertTrue(toast, toast.contains("Downloads"));
            ContentResolver cr0 = current().getContentResolver();
            Uri pdfUri = null;
            try (Cursor c = cr0.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[] {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.SIZE},
                    MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?", new String[] {"%highlighted%.pdf"}, MediaStore.MediaColumns._ID + " DESC")) {
                assertTrue("the exported PDF is in Downloads", c != null && c.moveToFirst());
                assertTrue("size " + c.getLong(1), c.getLong(1) > 1500);
                pdfUri = android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getLong(0));
            }
            try (android.os.ParcelFileDescriptor pfd = cr0.openFileDescriptor(pdfUri, "r"); android.graphics.pdf.PdfRenderer pr = new android.graphics.pdf.PdfRenderer(pfd)) {
                assertEquals("Android opens the exported PDF", 1, pr.getPageCount());
            }
            cr0.delete(pdfUri, null, null);
            click(".notes-head .icon-btn");

            // ---- export goes to Downloads/ReadAloud ----
            eval("window.__x=null;var P=window.Capacitor.Plugins.ReadAloudFiles;P.write({name:'apptest-export.txt',data:btoa('hello '),append:false})"
                + ".then(function(){return P.write({name:'apptest-export.txt',data:btoa('world'),append:true})})"
                + ".then(function(){return P.saveToDownloads({name:'apptest-export.txt',displayName:'apptest-export.txt',mime:'text/plain'})})"
                + ".then(function(r){window.__x=r},function(e){window.__x={error:String(e&&e.message||e)}})");
            String saved = waitFor("the export", "window.__x", 20_000);
            System.out.println("READALOUD export: " + saved);
            assertTrue(saved, saved.contains("Downloads"));
            String uri = new org.json.JSONObject(saved).getString("uri");
            ContentResolver cr = current().getContentResolver();
            try (Cursor c = cr.query(Uri.parse(uri), new String[] {MediaStore.MediaColumns.SIZE}, null, null, null)) {
                assertTrue(c != null && c.moveToFirst());
                assertEquals(11, c.getLong(0));
            }
            cr.delete(Uri.parse(uri), null, null);

            // ---- the screen layer crashes: the app must restart its screen, not die ----
            MainActivity before = current();
            before.runOnUiThread(() -> before.getBridge().getWebView().loadUrl("chrome://crash"));
            long end = System.currentTimeMillis() + 40_000;
            MainActivity after = null;
            while (System.currentTimeMillis() < end) {
                MainActivity now = current();
                if (now != null && now != before) {
                    after = now;
                    break;
                }
                Thread.sleep(300);
            }
            assertNotNull("the app came back with a fresh screen after the crash", after);
            waitFor("the library after the restart", "document.querySelector('.card .card-title') && document.querySelector('.card .card-title').textContent", 60_000);
            // Prepared audio and the engine are untouched.
            assertEquals("done", Prep.get(after).core.statuses().get(0).state);
            String again = waitFor("the stored audio after the restart", "/Audio ready/.test(document.querySelector('.card .prep').textContent)", 30_000);
            System.out.println("READALOUD after crash: audio still ready: " + again);
        }
    }

    @Test
    public void b_readsADocumentThatIsNotPreparedYet_andPauseWorks() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            // Work gently so most of the document is still unprepared when reading starts.
            eval("window.Capacitor.Plugins.ReadAloudPrep.setEffort({effort:'gentle',onlyCharging:false});return 1;");
            addPdf(PDF2_BASE64, "apptest2.pdf");
            waitFor("the new document", "[].some.call(document.querySelectorAll('.card .card-title'),function(t){return /Live Reading/.test(t.textContent)})", 60_000);
            // It starts preparing by itself (a voice is already chosen); pause it from its card.
            String card = "[].filter.call(document.querySelectorAll('.card'),function(c){return /Live Reading/.test(c.textContent)})[0]";
            waitFor("automatic preparation to start", "/Preparing audio|Waiting to prepare|Audio ready/.test(" + card + ".querySelector('.prep').textContent) && " + card + ".querySelector('.prep').textContent", 60_000);
            eval("var b=" + card + ".querySelector('.prep button');if(b&&/Pause/.test(b.textContent))b.click();return 1;");
            String paused = waitFor("the paused state", "/prepared|Audio ready/.test(" + card + ".querySelector('.prep').textContent) && " + card + ".querySelector('.prep').textContent", 30_000);
            System.out.println("READALOUD paused card: " + paused);
            PrepCore core = Prep.get(current()).core;
            int doneWhenPaused = -1;
            for (PrepCore.Status s : core.statuses()) if (s.title.contains("Live Reading")) doneWhenPaused = s.done;

            // Open it and press play: the service prepares from the reading position on demand.
            eval(card + ".querySelector('.card-title').click();return 1;");
            showPages();
            click(".play-btn");
            waitFor("playback", "document.querySelector('.play-btn').getAttribute('aria-label')==='Pause'", 30_000);
            String first = eval("return document.querySelector('.seek').value");
            waitFor("reading to move on through sentences made on demand", "Number(document.querySelector('.seek').value) >= Number(" + first + ") + 3", 240_000);
            assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));
            int doneNow = -1;
            String state = "";
            for (PrepCore.Status s : core.statuses()) if (s.title.contains("Live Reading")) { doneNow = s.done; state = s.state; }
            System.out.println("READALOUD live reading: prepared " + doneWhenPaused + " -> " + doneNow + " sentences while listening; job state " + state);
            assertTrue(doneNow > doneWhenPaused || doneWhenPaused >= 13);
            click(".play-btn");
            eval("window.Capacitor.Plugins.ReadAloudPrep.setEffort({effort:'balanced',onlyCharging:false});return 1;");
        }
    }

    /**
     * Sends a drag through Android's input system exactly as a real S Pen (or finger) would:
     * the WebView sees a pen or a touch, with its normal scrolling behaviour.
     * Positions are in the page's own (CSS) pixels.
     */
    private void drag(int toolType, double x0, double y0, double x1, double y1) throws Exception {
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        MainActivity a = current();
        final int[] loc = new int[2];
        inst.runOnMainSync(() -> a.getBridge().getWebView().getLocationOnScreen(loc));
        float dpr = Float.parseFloat(decode(eval("return String(window.devicePixelRatio)")));
        int source = toolType == MotionEvent.TOOL_TYPE_STYLUS
            ? (InputDevice.SOURCE_STYLUS | InputDevice.SOURCE_TOUCHSCREEN) : InputDevice.SOURCE_TOUCHSCREEN;
        long down = SystemClock.uptimeMillis();
        int steps = 16;
        for (int i = 0; i <= steps + 1; i++) {
            float t = Math.min(1f, i / (float) steps);
            int action = i == 0 ? MotionEvent.ACTION_DOWN : i == steps + 1 ? MotionEvent.ACTION_UP : MotionEvent.ACTION_MOVE;
            MotionEvent.PointerProperties pp = new MotionEvent.PointerProperties();
            pp.id = 0;
            pp.toolType = toolType;
            MotionEvent.PointerCoords pc = new MotionEvent.PointerCoords();
            pc.x = loc[0] + (float) (x0 + (x1 - x0) * t) * dpr;
            pc.y = loc[1] + (float) (y0 + (y1 - y0) * t) * dpr;
            pc.pressure = 1f;
            pc.size = 1f;
            MotionEvent ev = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, 1,
                new MotionEvent.PointerProperties[] {pp}, new MotionEvent.PointerCoords[] {pc}, 0, 0, 1f, 1f, 0, 0, source, 0);
            inst.sendPointerSync(ev);
            ev.recycle();
            Thread.sleep(25);
        }
        Thread.sleep(700);
    }

    /** The document's marks as saved on the tablet: [[kind, colour, quoted text, points], ...]. */
    private String marks() throws Exception {
        eval("window.__m=null;var q=indexedDB.open('readaloud');q.onsuccess=function(){var db=q.result;"
            + "var g=db.transaction('annotations').objectStore('annotations').getAll();g.onsuccess=function(){"
            + "window.__m=JSON.stringify(g.result.map(function(a){return [a.kind||'highlight',a.color,a.quote,a.stroke?a.stroke.pts.length/2:0]}));db.close();}};return 1;");
        return waitFor("the saved marks", "window.__m", 10_000);
    }

    private double num(String js) throws Exception {
        return Double.parseDouble(decode(eval("return String(" + js + ")")));
    }

    @Test
    public void c_sPenMarksTheWordsItIsDraggedOver_andScrollsEverywhereElse() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            String card = "[].filter.call(document.querySelectorAll('.card'),function(c){return /App Test Memo/.test(c.textContent)})[0]";
            waitFor("the first document", card, 30_000);
            eval(card + ".querySelector('.card-title').click();return 1;");
            showPages();
            waitFor("the tool panel", "(function(){var t=document.querySelector('.tools');return t&&!t.hidden&&t.querySelectorAll('button').length})()", 15_000);
            eval("window.scrollTo(0,0);return 1;");
            String before = marks();

            // ---- the highlighter, in green: it stays on that colour ----
            click(".tools [data-tool=hand]");
            click(".tools [data-tool=highlight]");
            click(".tools [data-tool=highlight]");
            waitFor("the colours", "(function(){var f=document.querySelector('.tools-fly');return f&&!f.hidden&&f.querySelectorAll('.ann-dot').length>=12})()", 10_000);
            click(".tools-fly .ann-dot[aria-label='Green']");
            assertEquals("\"highlight\"", eval("return document.querySelector('.pv').dataset.tool"));

            // ---- drag the pen over the second half of a line: only those words are marked, and the page stays put ----
            String line = "(function(){var e=document.querySelectorAll('.pv-page.drawn .pv-text span');for(var i=0;i<e.length;i++){"
                + "if(/Cash stayed/.test(e[i].textContent)){var b=e[i].getBoundingClientRect();return [b.left,b.top,b.width,b.height];}}return null;})()";
            waitFor("the line of text", line, 15_000);
            double lx = num(line + "[0]"), ly = num(line + "[1]"), lw = num(line + "[2]"), lh = num(line + "[3]");
            double scroll0 = num("window.scrollY");
            drag(MotionEvent.TOOL_TYPE_STYLUS, lx + lw * 0.64, ly + lh / 2, lx + lw * 0.97, ly + lh / 2);
            String afterPen = marks();
            System.out.println("READALOUD pen drag: before " + before + " after " + afterPen + " scrolled " + (num("window.scrollY") - scroll0));
            org.json.JSONArray list = new org.json.JSONArray(afterPen);
            assertEquals("one new mark", new org.json.JSONArray(before).length() + 1, list.length());
            org.json.JSONArray made = null;
            for (int i = 0; i < list.length(); i++) if ("#9be28a".equals(list.getJSONArray(i).getString(1))) made = list.getJSONArray(i);
            assertNotNull("a green highlight was made by the pen", made);
            assertEquals("highlight", made.getString(0));
            assertTrue("only the words under the pen: " + made.getString(2), made.getString(2).contains("stayed") && !made.getString(2).contains("Rates"));
            assertEquals("the page did not scroll while the pen marked", scroll0, num("window.scrollY"), 2.0);
            assertEquals("no popup after a pen stroke", "true", eval("return document.querySelector('.ann-pop').hidden"));

            // ---- the pen on an empty part of the page scrolls it and marks nothing ----
            double vw = num("window.innerWidth"), vh = num("window.innerHeight");
            double room = num("document.documentElement.scrollHeight-window.innerHeight");
            double blankY = Math.min(vh - 260, ly + lh + 320);
            drag(MotionEvent.TOOL_TYPE_STYLUS, vw / 2, blankY, vw / 2, blankY - 180);
            double scrolled = num("window.scrollY") - scroll0;
            System.out.println("READALOUD pen off the text: scrolled " + scrolled + " of " + room + " possible; marks " + marks());
            assertEquals("no mark from a pen drag off the text", list.length(), new org.json.JSONArray(marks()).length());
            if (room > 150) assertTrue("the pen scrolled the page: " + scrolled, scrolled > 40);

            // ---- a finger over the text scrolls too (fingers never mark unless that is switched on) ----
            eval("window.scrollTo(0,0);return 1;");
            Thread.sleep(600);
            ly = num(line + "[1]");
            drag(MotionEvent.TOOL_TYPE_FINGER, lx + lw * 0.3, ly + lh / 2, lx + lw * 0.35, ly + lh / 2 - 90);
            double fingerScroll = num("window.scrollY");
            System.out.println("READALOUD finger on the text: scrolled " + fingerScroll);
            assertEquals("no mark from a finger", list.length(), new org.json.JSONArray(marks()).length());
            if (room > 150) assertTrue("the finger scrolled the page: " + fingerScroll, fingerScroll > 20);

            // ---- the pen tool draws; the eraser rubs it out; undo brings it back ----
            eval("window.scrollTo(0,0);return 1;");
            Thread.sleep(600);
            click(".tools [data-tool=pen]");
            scroll0 = num("window.scrollY");
            ly = num(line + "[1]");
            double drawY = Math.min(vh - 260, ly + lh + 260);
            drag(MotionEvent.TOOL_TYPE_STYLUS, vw / 2 - 150, drawY, vw / 2 + 150, drawY + 40);
            waitFor("the drawing on the page", "document.querySelectorAll('.pv-ink path').length", 10_000);
            assertEquals("the page did not scroll while drawing", scroll0, num("window.scrollY"), 2.0);
            String drawn = marks();
            System.out.println("READALOUD drawing: " + drawn);
            assertTrue(drawn, drawn.contains("\"ink\""));
            click(".tools [data-tool=eraser]");
            drag(MotionEvent.TOOL_TYPE_STYLUS, vw / 2, drawY - 60, vw / 2, drawY + 100);
            waitFor("the drawing to be rubbed out", "document.querySelectorAll('.pv-ink path').length===0", 10_000);
            assertFalse(marks().contains("\"ink\""));
            click(".tools [aria-label=Undo]");
            waitFor("undo to bring the drawing back", "document.querySelectorAll('.pv-ink path').length===1", 10_000);

            // Tidy up: remove the drawing again and go back to plain reading.
            click(".tools [aria-label=Undo]");
            waitFor("the drawing to be gone", "document.querySelectorAll('.pv-ink path').length===0", 10_000);
            click(".tools [data-tool=hand]");
            assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));
        }
    }

    @Test
    public void d_goTo_bookmarks_andSearch() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            String card = "[].filter.call(document.querySelectorAll('.card'),function(c){return /App Test Memo/.test(c.textContent)})[0]";
            waitFor("the first document", card, 30_000);
            eval(card + ".querySelector('.card-title').click();return 1;");
            showPages();
            eval("window.scrollTo(0,0);return 1;");

            // ---- the Go to panel: chapters (or a clear message), and the page box ----
            click(".topbar [aria-label^='Go to']");
            String list = waitFor("the chapter list", "(function(){var n=document.querySelector('.nav');if(!n||getComputedStyle(n).display==='none')return null;"
                + "var items=n.querySelectorAll('.nav-item').length,empty=n.querySelector('.notes-empty');"
                + "if(empty&&/Looking/.test(empty.textContent))return null;return items?('chapters:'+items+' '+n.querySelector('.nav-item').textContent):(empty?'empty:'+empty.textContent:null)})()", 30_000);
            System.out.println("READALOUD go to: " + list);
            eval("var i=document.querySelector('.nav-page-input');i.value='1';i.form.requestSubmit();return 1;");
            waitFor("the jump message", "[].some.call(document.querySelectorAll('.toast'),function(t){return /Page 1/.test(t.textContent)})", 10_000);

            // ---- a bookmark on this page: the ribbon shows, it is listed, and it is saved ----
            String saved = "(function(){if(!window.__bm){window.__bm='?';var q=indexedDB.open('readaloud');q.onsuccess=function(){var d=q.result;"
                + "var g=d.transaction('docs').objectStore('docs').getAll();g.onsuccess=function(){window.__bm=String(g.result.reduce(function(n,x){return n+(x.bookmarks||[]).length},0));d.close();};};}"
                + "var v=window.__bm;if(v!=='?'){window.__bm=null;return 'n'+v;}return null;})()";
            String had = waitFor("the saved bookmarks", saved, 10_000);
            click(".topbar .bm");
            waitFor("the ribbon on the page", "document.querySelector('.pv-bookmark')", 10_000);
            assertEquals("\"true\"", eval("return document.querySelector('.topbar .bm').getAttribute('aria-pressed')"));
            click(".nav-tab[data-tab=bookmarks]");
            waitFor("the bookmark in the list", "document.querySelectorAll('.nav-row').length===1", 10_000);
            Thread.sleep(500);
            String now = waitFor("the saved bookmarks", saved, 10_000);
            System.out.println("READALOUD bookmarks saved: " + had + " -> " + now);
            assertEquals("one bookmark was saved", Integer.parseInt(had.substring(1)) + 1, Integer.parseInt(now.substring(1)));
            click(".topbar .bm");
            waitFor("the ribbon to go", "!document.querySelector('.pv-bookmark')", 10_000);

            // ---- search: the word is found and shown on the page; a word that is not there says so ----
            click(".topbar [aria-label='Search this document']");
            waitFor("the search box", "(function(){var f=document.querySelector('.find');return f&&!f.hidden})()", 10_000);
            eval("var i=document.querySelector('.find-input');i.value='CASH';i.dispatchEvent(new Event('input',{bubbles:true}));return 1;");
            String count = waitFor("the search result", "(function(){var c=document.querySelector('.find-count').textContent;return /of/.test(c)?c:null})()", 10_000);
            System.out.println("READALOUD search: " + count + " boxes " + eval("return document.querySelectorAll('.pv-find').length"));
            assertEquals("1 of 1", count);
            assertEquals("1", eval("return document.querySelectorAll('.pv-find.cur').length"));
            click(".find [aria-label='List all places found']");
            waitFor("the result in the list", "(function(){var h=document.querySelector('.nav-item.hit');return h&&/Cash/.test(h.textContent)})()", 10_000);
            eval("var i=document.querySelector('.find-input');i.value='zebra';i.dispatchEvent(new Event('input',{bubbles:true}));return 1;");
            waitFor("the not-found message", "/Not found/.test(document.querySelector('.find-count').textContent)", 10_000);
            click(".find [aria-label='Close search']");
            waitFor("the search marks to go", "document.querySelectorAll('.pv-find').length===0&&document.querySelector('.find').hidden", 10_000);
            click(".nav [aria-label^='Close']");
            assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));
        }
    }

    /** evaluateJavascript returns JSON: turn a JSON string back into its text. */
    @Test
    public void e_readingComfort_backgrounds_bionic_fonts_andFullScreen() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            String card = "[].filter.call(document.querySelectorAll('.card'),function(c){return /App Test Memo/.test(c.textContent)})[0]";
            waitFor("the first document", card, 30_000);
            eval(card + ".querySelector('.card-title').click();return 1;");
            // It was left on its real pages: each document remembers how it was shown.
            waitFor("the pages, as this document was left", "document.querySelector('.pv-page.drawn canvas')", 60_000);
            assertEquals("true", eval("return !document.querySelector('.reader-text')"));

            click(".topbar .aa");
            waitFor("the reading comfort panel", "(function(){var n=document.querySelector('.look');return n&&getComputedStyle(n).display!=='none'&&n.querySelectorAll('.look-paper').length===10})()", 10_000);

            // ---- sepia: the app and the PDF page take the colour ----
            click(".look-paper[data-paper='sepia']");
            String sepia = waitFor("the sepia background", "(function(){if(document.documentElement.dataset.paper!=='sepia')return null;var h=getComputedStyle(document.querySelector('.pv-hl'));"
                + "return getComputedStyle(document.body).backgroundColor+' | page '+h.backgroundColor+' '+h.mixBlendMode+' | bar '+getComputedStyle(document.querySelector('.player')).backgroundColor})()", 10_000);
            System.out.println("READALOUD sepia: " + sepia);
            assertTrue(sepia, sepia.startsWith("rgb(240, 226, 196) | page rgb(240, 226, 196) multiply"));
            assertFalse("the bars follow the background too: " + sepia, sepia.endsWith("rgb(255, 255, 255)"));

            // ---- paper: a faint grain, like an e-reader ----
            click(".look-paper[data-paper='paper']");
            String grain = waitFor("the paper grain", "(function(){if(!document.documentElement.hasAttribute('data-grain'))return null;return getComputedStyle(document.body).backgroundImage.slice(0,30)})()", 10_000);
            assertTrue(grain, grain.contains("data:image/svg"));

            // ---- dark: light print on a dark page ----
            click(".look-paper[data-paper='dark']");
            String dark = waitFor("the dark page", "(function(){if(!document.documentElement.hasAttribute('data-dark'))return null;var c=document.querySelector('.pv-page.light canvas');"
                + "return c?getComputedStyle(c).filter+' | text '+getComputedStyle(document.body).color+' | '+getComputedStyle(document.querySelector('.pv-hl')).mixBlendMode:null})()", 10_000);
            System.out.println("READALOUD dark: " + dark);
            assertTrue(dark, dark.contains("invert(1)") && dark.contains("screen"));
            click(".look-paper[data-paper='sepia']");

            // ---- bionic reading: turning it on shows the text view, with bold word starts and the same words ----
            click(".look [data-bionic]");
            String bionic = waitFor("bionic text", "(function(){var t=document.querySelector('.reader-text');return t&&t.querySelectorAll('b').length?('bold:'+t.querySelectorAll('b').length+' | '+t.querySelector('.s').innerHTML.slice(0,60)+' | '+t.querySelector('.s').textContent.slice(0,30)):null})()", 20_000);
            System.out.println("READALOUD bionic: " + bionic);
            assertTrue(bionic, bionic.contains("<b>"));
            click(".look [data-bionic]");
            waitFor("plain text again", "document.querySelector('.reader-text')&&document.querySelectorAll('.reader-text b').length===0", 10_000);
            click(".look [data-bionic]");
            waitFor("bionic text again", "document.querySelectorAll('.reader-text b').length>0", 10_000);

            // ---- fonts that come with the app, and the text size ----
            click(".look [data-font='book']");
            String font = waitFor("the book font", "(function(){var f=getComputedStyle(document.querySelector('.reader-text')).fontFamily;"
                + "return /Literata/.test(f)&&document.fonts.check('16px Literata')&&document.fonts.check('700 16px Literata')?f:null})()", 20_000);
            click(".look [data-font='dyslexic']");
            waitFor("the dyslexia-friendly font", "/OpenDyslexic/.test(getComputedStyle(document.querySelector('.reader-text')).fontFamily)&&document.fonts.check('16px OpenDyslexic')", 20_000);
            click(".look [data-font='clear']");
            waitFor("the clear font", "/Atkinson/.test(getComputedStyle(document.querySelector('.reader-text')).fontFamily)&&document.fonts.check('16px \"Atkinson Hyperlegible\"')", 20_000);
            String size = waitFor("the text size", "getComputedStyle(document.querySelector('.reader-text')).fontSize", 5_000);
            click(".look [aria-label='Larger text']");
            String bigger = waitFor("larger text", "(function(){var s=getComputedStyle(document.querySelector('.reader-text')).fontSize;return parseFloat(s)>" + Float.parseFloat(size.replace("px", "")) + "+1?s:null})()", 10_000);
            System.out.println("READALOUD fonts: " + font + " | size " + size + " -> " + bigger);

            // ---- full screen: the app's bars and the tablet's bars go away, and come back ----
            click(".look-full");
            waitFor("full-screen reading", "document.getElementById('app').classList.contains('immersive')&&getComputedStyle(document.querySelector('.topbar')).display==='none'"
                + "&&getComputedStyle(document.querySelector('.player')).display==='none'&&getComputedStyle(document.querySelector('.full-bar')).display!=='none'", 10_000);
            boolean hidden = false;
            for (int i = 0; i < 20 && !hidden; i++) { Thread.sleep(500); hidden = !statusBarVisible(); }
            System.out.println("READALOUD full screen: status bar hidden " + hidden);
            assertTrue("the tablet's status bar is hidden in full screen", hidden);
            click(".full-bar [aria-label='Leave full screen']");
            waitFor("the bars to come back", "!document.getElementById('app').classList.contains('immersive')&&getComputedStyle(document.querySelector('.topbar')).display!=='none'", 10_000);
            boolean back = false;
            for (int i = 0; i < 20 && !back; i++) { Thread.sleep(500); back = statusBarVisible(); }
            assertTrue("the tablet's status bar is back", back);

            // ---- the look is kept when the app is opened again (the next test run starts clean) ----
            click(".topbar .aa");
            click(".look-paper[data-paper='auto']");
            click(".look [data-font='standard']");
            click(".look [aria-label='Smaller text']");
            click(".look [data-view='pages']");
            waitFor("the pages again", "document.querySelector('.pv-page.drawn canvas')&&!document.documentElement.dataset.paper", 30_000);
            assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));
        }
    }

    private static String decode(String v) {
        try {
            Object o = new org.json.JSONTokener(v).nextValue();
            return o instanceof String ? (String) o : v;
        } catch (Exception e) {
            return v;
        }
    }

    private static String nullIfJsonNull(String s) {
        return s == null || "null".equals(s) ? null : s;
    }
}

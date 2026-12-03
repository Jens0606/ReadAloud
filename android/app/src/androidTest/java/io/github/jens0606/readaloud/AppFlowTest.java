package io.github.jens0606.readaloud;

import static org.junit.Assert.*;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.MediaStore;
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
public class AppFlowTest {

    private static final String PDF_BASE64 = "JVBERi0xLjQKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUgo+PgplbmRvYmoKMiAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYSAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjEgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iagozIDAgb2JqCjw8Ci9CYXNlRm9udCAvSGVsdmV0aWNhLUJvbGQgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YyIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKNCAwIG9iago8PAovQ29udGVudHMgOCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCA3IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago1IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgNyAwIFIgL1R5cGUgL0NhdGFsb2cKPj4KZW5kb2JqCjYgMCBvYmoKPDwKL0F1dGhvciAoXChhbm9ueW1vdXNcKSkgL0NyZWF0aW9uRGF0ZSAoRDoyMDI2MTIwMzIwNDYwMyswMCcwMCcpIC9DcmVhdG9yIChcKHVuc3BlY2lmaWVkXCkpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoRDoyMDI2MTIwMzIwNDYwMyswMCcwMCcpIC9Qcm9kdWNlciAoUmVwb3J0TGFiIFBERiBMaWJyYXJ5IC0gXChvcGVuc291cmNlXCkpIAogIC9TdWJqZWN0IChcKHVuc3BlY2lmaWVkXCkpIC9UaXRsZSAoQXBwIFRlc3QgTWVtbykgL1RyYXBwZWQgL0ZhbHNlCj4+CmVuZG9iago3IDAgb2JqCjw8Ci9Db3VudCAxIC9LaWRzIFsgNCAwIFIgXSAvVHlwZSAvUGFnZXMKPj4KZW5kb2JqCjggMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggMjYxCj4+CnN0cmVhbQpHYXQ9YjV1LDxPJjRRPVJgRXJaU1A7LEBHUVBAN0MoLkU6cUpcIlFpJyJiU1ZXT0hOJytzXjlAS0xXNm5POG8qPDshWkpNXkBmOW5FVyZFTiRYU0goZHQiKFtedCQvbmNfISJLPVtVMz5cXlEzYWw9bEE9USJLN2dWbmxcOig/QHJMWzNPbnAvazMoayJqYW1uUWYqKVdlVklTdEknOWI1SW9iM0NMImIrQW1DRDRGTVUrZzpIXiZdQ1lzMWMvNHJOLUtETlRqSXIoPS4sTDVsI1pUWUNCJiFPaixSNi4tKVFAZ1lgbi8sQnJBKSU9JD9APkBjQDVlP0JdITMtUGRTUj9kfj5lbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDA2MSAwMDAwMCBuIAowMDAwMDAwMTAyIDAwMDAwIG4gCjAwMDAwMDAyMDkgMDAwMDAgbiAKMDAwMDAwMDMyMSAwMDAwMCBuIAowMDAwMDAwNTI0IDAwMDAwIG4gCjAwMDAwMDA1OTIgMDAwMDAgbiAKMDAwMDAwMDg3MiAwMDAwMCBuIAowMDAwMDAwOTMxIDAwMDAwIG4gCnRyYWlsZXIKPDwKL0lEIApbPDFiYWU0ODA5NzQ0NjhjYmQyNzc0MjdjZTQ3YjFmNTBhPjwxYmFlNDgwOTc0NDY4Y2JkMjc3NDI3Y2U0N2IxZjUwYT5dCiUgUmVwb3J0TGFiIGdlbmVyYXRlZCBQREYgZG9jdW1lbnQgLS0gZGlnZXN0IChvcGVuc291cmNlKQoKL0luZm8gNiAwIFIKL1Jvb3QgNSAwIFIKL1NpemUgOQo+PgpzdGFydHhyZWYKMTI4MgolJUVPRgo=";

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

    private static String quote(String s) {
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'") + "'";
    }

    @Test
    public void addPdf_prepareAudio_listen_export_andSurviveACrash() throws Exception {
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
            eval("var b=atob('" + PDF_BASE64 + "');var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);"
                + "var f=new File([u],'apptest.pdf',{type:'application/pdf'});var dt=new DataTransfer();dt.items.add(f);"
                + "var inp=document.querySelector('input[type=file]');inp.files=dt.files;inp.dispatchEvent(new Event('change'));return 'ok';");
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

            // ---- open it: real PDF pages are drawn ----
            click(".card .card-title");
            waitFor("the PDF page to be drawn", "document.querySelector('.pv-page.drawn canvas') && document.querySelector('.pv-page.drawn canvas').width", 60_000);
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

    /** evaluateJavascript returns JSON: turn a JSON string back into its text. */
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

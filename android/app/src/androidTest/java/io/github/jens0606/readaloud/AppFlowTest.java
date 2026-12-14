package io.github.jens0606.readaloud;

import static org.junit.Assert.*;

import android.Manifest;
import android.app.Activity;
import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.Intent;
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

    /** A six-page report with a contents page, footnotes, citations, a table, captions and a reference list. */
    private static final String PDF3_BASE64 = "JVBERi0xLjQKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUiAvRjMgNCAwIFIKPj4KZW5kb2JqCjIgMCBvYmoKPDwKL0Jhc2VGb250IC9IZWx2ZXRpY2EgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YxIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKMyAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYS1Cb2xkIC9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nIC9OYW1lIC9GMiAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjQgMCBvYmoKPDwKL0Jhc2VGb250IC9UaW1lcy1Sb21hbiAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjMgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iago1IDAgb2JqCjw8Ci9Db250ZW50cyAyMCAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCAxOSAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKNiAwIG9iago8PAovQ29udGVudHMgMjEgMCBSIC9NZWRpYUJveCBbIDAgMCA1OTUuMjc1NiA4NDEuODg5OCBdIC9QYXJlbnQgMTkgMCBSIC9SZXNvdXJjZXMgPDwKL0ZvbnQgMSAwIFIgL1Byb2NTZXQgWyAvUERGIC9UZXh0IC9JbWFnZUIgL0ltYWdlQyAvSW1hZ2VJIF0KPj4gL1JvdGF0ZSAwIC9UcmFucyA8PAoKPj4gCiAgL1R5cGUgL1BhZ2UKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0NvbnRlbnRzIDIyIDAgUiAvTWVkaWFCb3ggWyAwIDAgNTk1LjI3NTYgODQxLjg4OTggXSAvUGFyZW50IDE5IDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago4IDAgb2JqCjw8Ci9Db250ZW50cyAyMyAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCAxOSAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKOSAwIG9iago8PAovQ29udGVudHMgMjQgMCBSIC9NZWRpYUJveCBbIDAgMCA1OTUuMjc1NiA4NDEuODg5OCBdIC9QYXJlbnQgMTkgMCBSIC9SZXNvdXJjZXMgPDwKL0ZvbnQgMSAwIFIgL1Byb2NTZXQgWyAvUERGIC9UZXh0IC9JbWFnZUIgL0ltYWdlQyAvSW1hZ2VJIF0KPj4gL1JvdGF0ZSAwIC9UcmFucyA8PAoKPj4gCiAgL1R5cGUgL1BhZ2UKPj4KZW5kb2JqCjEwIDAgb2JqCjw8Ci9Db250ZW50cyAyNSAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCAxOSAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKMTEgMCBvYmoKPDwKL091dGxpbmVzIDEzIDAgUiAvUGFnZU1vZGUgL1VzZU5vbmUgL1BhZ2VzIDE5IDAgUiAvVHlwZSAvQ2F0YWxvZwo+PgplbmRvYmoKMTIgMCBvYmoKPDwKL0F1dGhvciAoYW5vbnltb3VzKSAvQ3JlYXRpb25EYXRlIChEOjIwMjYxMjA0MjE1ODEwKzAwJzAwJykgL0NyZWF0b3IgKGFub255bW91cykgL0tleXdvcmRzICgpIC9Nb2REYXRlIChEOjIwMjYxMjA0MjE1ODEwKzAwJzAwJykgL1Byb2R1Y2VyIChSZXBvcnRMYWIgUERGIExpYnJhcnkgLSBcKG9wZW5zb3VyY2VcKSkgCiAgL1N1YmplY3QgKHVuc3BlY2lmaWVkKSAvVGl0bGUgKExpcXVpZGl0eSBSZXBvcnQpIC9UcmFwcGVkIC9GYWxzZQo+PgplbmRvYmoKMTMgMCBvYmoKPDwKL0NvdW50IDUgL0ZpcnN0IDE0IDAgUiAvTGFzdCAxOCAwIFIgL1R5cGUgL091dGxpbmVzCj4+CmVuZG9iagoxNCAwIG9iago8PAovRGVzdCBbIDUgMCBSIC9GaXQgXSAvTmV4dCAxNSAwIFIgL1BhcmVudCAxMyAwIFIgL1RpdGxlIChJbnRyb2R1Y3Rpb24pCj4+CmVuZG9iagoxNSAwIG9iago8PAovRGVzdCBbIDcgMCBSIC9GaXQgXSAvTmV4dCAxNiAwIFIgL1BhcmVudCAxMyAwIFIgL1ByZXYgMTQgMCBSIC9UaXRsZSAoMSBXaHkgbGlxdWlkaXR5IG1hdHRlcnMpCj4+CmVuZG9iagoxNiAwIG9iago8PAovRGVzdCBbIDggMCBSIC9GaXQgXSAvTmV4dCAxNyAwIFIgL1BhcmVudCAxMyAwIFIgL1ByZXYgMTUgMCBSIC9UaXRsZSAoMiBUaGUgbnVtYmVycykKPj4KZW5kb2JqCjE3IDAgb2JqCjw8Ci9EZXN0IFsgOSAwIFIgL0ZpdCBdIC9OZXh0IDE4IDAgUiAvUGFyZW50IDEzIDAgUiAvUHJldiAxNiAwIFIgL1RpdGxlICgzIE91ciBhZHZpY2UpCj4+CmVuZG9iagoxOCAwIG9iago8PAovRGVzdCBbIDEwIDAgUiAvRml0IF0gL1BhcmVudCAxMyAwIFIgL1ByZXYgMTcgMCBSIC9UaXRsZSAoUmVmZXJlbmNlcykKPj4KZW5kb2JqCjE5IDAgb2JqCjw8Ci9Db3VudCA2IC9LaWRzIFsgNSAwIFIgNiAwIFIgNyAwIFIgOCAwIFIgOSAwIFIgMTAgMCBSIF0gL1R5cGUgL1BhZ2VzCj4+CmVuZG9iagoyMCAwIG9iago8PAovRmlsdGVyIFsgL0FTQ0lJODVEZWNvZGUgL0ZsYXRlRGVjb2RlIF0gL0xlbmd0aCA0NTAKPj4Kc3RyZWFtCkdhdD0mYj4sci8mQTdgZmsjYDAlRm8iWFVVZio+OiEiJi0qQ19KME4xajNYciVLMVkpSlFASSw4Qj1bPVJHRS4mIlwvRFhzMzJLai48MGJkK0IkOG5AWmpELW4kLyUuaCo/P15BZ3QlLTMxOCkvRjVDOzRlLHVpbG4/K2F1Ym9kdCY4cywsWDxCPyUrX2BKTyUvX1c9I0NHJGA6K1lQKTsnPkpHbVpVT1NjNjZxUihqLmtAKSQhRCRTVm1iLltDb2knVlRSYmE+I2RtITxNTD1fIiNgOU5XQT5pQkkzVmJfUD5zTG4kPk1eWygkQyctI187aGU4Jic/VEpkSS9iJV4iYl8nWi1mQVwyNl5Za0YtVCFHOmhvLnFuc1shUTNOMl0+TDokTDdsMyErOT4kXj8yQCxcbyI4JEdnOmBIS2g3ZjEoJVhyKiU2YnFZc0ctXVpSPyo6PV9idDleYStEMGw9Ny82V1lEJUxkKmU+UUQyZlNEVFQ8czw6J0xYLydAMCZJLU4iKks9MF8sVztzRSUiN0w/b0I7R09EZk5zJUNkOkBgNkItR15CMV9KYmFOXyxqUy4qYClQcF0qLVVeI1R+PmVuZHN0cmVhbQplbmRvYmoKMjEgMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggNDAxCj4+CnN0cmVhbQpHYXVhOzkyQzNwKGUrMnNNSmtNZFc6V0B0PkUnc1YtOlpKJm9gdVFDLEVRPmthbyRLaWBebS10IWZJWVpZXERHXi9nZ1hSZTFLSjVvKlhEWl9wb2IzOUwqTHIxVzJPQ15vXkBUJDMhKzsjUkVuXlBZKyFSRDVALCJxaicyV3MyOHAoUSY/aE87Qko/OyVwSWRHWzVHQUo/XCFTMUlIY3JmaCExZmNeSmZiUTU4SzE7PUk2XDNZQU4jLj8jSWlfJWFrQ1s7aFpXXjBudSIoOkE7cTowLVcubShXPmsmJCFPal0hWllPVCNQXV1rPyEzRWMhN2ZlLGUqXV43Lj5CODRFUGddclUsSSwtJVJDP1QqU2hYNF1CWE5ENkFDVmMxP1FrOEBBXTZtKjFRRTg0bGAxTCprTjM9YEZrVS4mTEdYT001YnRgMS1uT2IwOk9WS1Z1X0IrKXExNjoyZS1iNFYyMiEiTDZjZDY1dGI9QlQ/dSRkT00uMUE7TWI1QDBHUDQmSE1pJ2oobTZPJG4zWyF+PmVuZHN0cmVhbQplbmRvYmoKMjIgMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggOTA1Cj4+CnN0cmVhbQpHYXQ9KGFfb2llJkFAcmtoVSpjV2BLXCJWUyJfPy5aaXBkRWtUUychW1JNI0dNSCEhZFk1YzQnSER0MFE0cDFxbzp1b2kpQWskMUxRXGJCOSVHXidUXWJfNS9uZSxEck4wJlAwUWI8KEgnOE4uLSdbb3BGYlwkR2FUQVVnL3BuTS1ocG9ISC9SaW5tcDwvUGM3NkRda1dXJVtZUGctTWRrOikxcT86ZVU4VkZaN0M2T2FkWG5JZHFRQ0NiY1o6YVklVUUwbzpeW0RzdCI3bDZAQUI1PiwnRDNWXElrQjFZYTVEI21qbTJVcS8mZ1UvbFw4WyM1M0B0Lj8rP09baWozZGVTM24tUjpgLjc1X1hRUUBZa046Z2xGJWEoQ1RwS2NCLT10cDgkJj9maWM8YltPay5RbiZfJSg2by5QUmckSmVzPUolVjVDSy9PVVxdaU4ialc3IjhGVGthImoyJE8tSUwybnM2KjtnNXE3Qls4YmtHJjhqI19yITxzYlAlcVheMWR1cSFQTXFRY0FMPWVIakZ1QTg9I0VkW3BNLkRKTTU1bXQ/KG8+SkFQSy9YUks1NUVOTTghRzcvRS8rWS1oSUkrYiRhSzFAKFBCYFUqLExxL2o3ZCxuQzUkbGZmcUAnPjYhRk1yKCI8QHFmLVc3MFBNUFBvc19DU1JgXC49Qls4akZEcXBGMFE9R0xSYkMtZUxNVkxnZSFnUTtEXUEyMmxmU0UzTGskY1xoRl5hZmFZcFVgR1M6PzpeIzhaQVhvKTIsYHRvS2lGdXRDMVdtOlw0JUpWblY2b2wsJUdOZm5BKnRDTmVoMlxJLHBIaDsiSFZdZzRcLDlkOUdlanRrXyxVV0tRSEpdY205MFc/OSIhZygzWEAtbmdHMCFLUFJDXipHZzJBZTBdaV9JJUs1N29XKz1xTEFjLlRzMTwtYjghXXItLlRMTEYpRF00TyxuZmpRMWppcj5kYCtTJW9SPlxzLmFbOEs7XHNqLj8vdT50SUheJXVCWW5hRklTTHRLLUciTFdTLjNRJWMkN3BEa2VBZUwnPyshLnRVTmBEKVlvbmRwU1cvSUdFPm9UPkhpb3JIQy9uXUUyQT9LZz5JLnFQa3RlKE5mb0lAITtXMiJYXj5iOiozQGIkSykoLjsuNlFFOycuLHBhXEs5c20oTTkpUE1OKzIySFphMFlxcjw5Ji5YNSF+PmVuZHN0cmVhbQplbmRvYmoKMjMgMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggOTgwCj4+CnN0cmVhbQpHYXQ9Kj8jUTJkJ1JlPDJcPCNIRjBvWXFwZ1kvY25WRmF1cnJkW0ErNVNcNlFfa1FNTG4oSjZtOWsuJ3FCbkxPZmdpTGZMRiJbWV9yIi9JKlsvZFpeSShDW2ordDImLmlaTyFII0NKKj4wKzJmMkFlQVEuJUolMFFuSGxpP1JOJDpSXmg4SzNRVTlBN1chSytvTFBldE1rUiw1WSo0aGhMRWlENWZxJGNAVCpXPygoWTlfTz9dLXM/dENDTj4lQ0dpSWNjXiVjRjk+Mi1mOnBucStrUmpxYVdhWCNYWEsrPWJoSSshI0pRTiJlPD1MU2BQPEc2NWdmZl4+LjIzJDtGMSxobExHQFxlXjZXNlxlRTZRL0IvNWlzUCRLW1UlMio7ImU4Jj86Q1c3MjcyZkxfI0k8Y1pOU1ByOT1pX19VI2A1cDpKM2M9STVVRDM4aS1abyVON1YwSFoqVVckTUc+NVAsOkV1ayE0bj1JaF0zXyRVN140MztAWV43bjRzR3QrblNUa0E9I2tzayQ/QnA4R1dlInJBZTldRyV1cy4nOi06WFVARFg4J0doVHUlMnQ9alshSW5qYEZWJmc9MzZrMkNtRC82PypmaDBEJy04R1UlT1NiVWw/KlorL3RzQF9ZNjJoNU01Mi5PKmVjX0tFQTY+dG5WZFJqTWgoWnQuWVQtLXJZZjdMSldWXSQ4KjwrYkBOXV9eQlZhVE5xNVUtcHMhTzZOO2shK1Voc3BfbCZMOE1LOz9FY0phKTs+Ql4wYnQhWCU4cTwzJkhPRjQ7Zlw0NksnRyo2RXJLLDRJO21oVkNjUEssRyZHXlcrKSY7OjMwK0hpYXQ0MVVkL10yMmJUKGw8XHBAPVAxM3Q7bEcrZ1ZUWTxJSzdNYU0qLFBaNVRCLXQ/YXE0O0wmLFIuRUEpXm0iRkM2L1s2PWlXRipba15iYlMwUkRZSSktbCZgdWQyWTRGT1I3NCYjV3QjKEJsZ2YvRTZCOi11V2xddGZSVmRJZzNtaSwhMGkmOT88QyUrLjVAPCsoSCVBTlFvXTI2RHU6SC5LZigkbEVkQWBoPCpUZUJnI0ApWVM8KzFOXk5gPklnUzxFV29SJC9TX18wK28+M0VTTWhASC1JJC5yNiZsb1VXWExgIT5SKDRvZ2MoXWdnJ04oN0NrcF1ZQHVBXnFaQCkiZSZjJz4yUChDSVBecFUkbDAlVmEkTkluMEI0MiI5WmtqbkdvaTFJayYmVHJWMV5xL2MyVlplImVbcz1fbUJCRkE6LFFYVEFOYEVLKEFlRyhaSWZYMCE6UFx+PmVuZHN0cmVhbQplbmRvYmoKMjQgMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggNDYyCj4+CnN0cmVhbQpHYiFsWzV1Myt1J1NQclInbSRHdE85T0BkVUYkbj0pSXBXKz1RLVpoZEtPaDJDQih1LlByQDBbWyJtTSwtIV08XURoXURRSldQcl5tc0c7b0FAVDJhJi51Mk82a1VjZFNvQzBZNSJCKTdTNC9la0VLSSdoUF0tJTZvRTJFPm5RaUU7OXApT3AnZDNwMjwmRXUuaXRzR09KTGlqSWRmbSUkQT0jSVhRLVYrO0Jkc1RCYC5MSWpGbypEJ21HVmBTT1w2cGcmZ0crOTskLiwnPS1fMywvOEBQX1pqdWExWSNOQ1FCcm0uVC8+T24rVylMJ1hFaEpIOiMxJ1wwajxpT1UqVCxJSyFSYywmL0FbXGRZIXVhaC5daUliMykiNU5BanRHLCEiWlhjPGNdUydbXGckLVQnTCtuVj43Q0FbIW4pIWRkOUdDV1VcIipeIi1BbDk/ZVFfRHJdYS1VO0s0WGZbdXFpTS8+Iz1TMU0sRE4rKjAtLV05UTpUQGY7T1xoM186W0IqPUNiJ0sqVlYuQmhSU2sqcGM0c1YmOCdtVjVJOCo2dWE/Z2MvMU5TS19HW0k0RGxvMTooYT1jK0trJT8pWl0hMCJWbVxZSUwwfj5lbmRzdHJlYW0KZW5kb2JqCjI1IDAgb2JqCjw8Ci9GaWx0ZXIgWyAvQVNDSUk4NURlY29kZSAvRmxhdGVEZWNvZGUgXSAvTGVuZ3RoIDQ5Nwo+PgpzdHJlYW0KR2F0PWdkOyVEaSdTYylKJ2BZIWMqNylaRio0cEY8PTtkcmgyQU5oQF4vOkVcNnFdKT9QMjRLb1lOMkxVQHVydGYjX10hTFREZyZJQGI1O1dXczJaM0koXmsnIWA9VHUuIyMxTSVsJkFPZDpxXSlfKiI4WEghXVFMTFJYKlQkKnRNW14lP20hKzwkIy1PTWkzKkEwKUY5XFJyYWpAUVQ+PiI3YUA6KydlXTQ6XUtVVTgsaS1kb3VMTC1wN09kI01daFsyMm0kWzJATSw6QlAqa2ZcKjkiSWQ+WTNbIV1uK1VWMTokMUVgSz1CWylfTGV0Q0MlaStwPyI1U24xcEFzaXQxSGtQMEtiQ2RUS21dLi9oZXNEQiVUdFcwdFMxbz1NQTYuI1hZZm9WM2RnRSonWmc6TUVrVCdfZD9hNFlOJkUvZW4uLjI6Y1NfYTYoL1xtU0VXbj9MMV1VcE0taEE9MDI4UCgiPCFuRCdTZSVlQjBXIS0qNElxJ3VsREQnSF1bJkFPJkZHTUo1Q1ZTOUlgbTZLZDgpXigyQV4pM1MmOT5AZmotNFpQNGI6bkopNUlBc1xSXTtNcSFjMCEvb0VmRU5CbWYmJmFwXkhTXGk8QiwtTDlMKTwtN05PPTokNE9iZkxsRCQtTkhWU2F0KHItfj5lbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCAyNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwNjEgMDAwMDAgbiAKMDAwMDAwMDExMiAwMDAwMCBuIAowMDAwMDAwMjE5IDAwMDAwIG4gCjAwMDAwMDAzMzEgMDAwMDAgbiAKMDAwMDAwMDQ0MCAwMDAwMCBuIAowMDAwMDAwNjQ1IDAwMDAwIG4gCjAwMDAwMDA4NTAgMDAwMDAgbiAKMDAwMDAwMTA1NSAwMDAwMCBuIAowMDAwMDAxMjYwIDAwMDAwIG4gCjAwMDAwMDE0NjUgMDAwMDAgbiAKMDAwMDAwMTY3MSAwMDAwMCBuIAowMDAwMDAxNzU4IDAwMDAwIG4gCjAwMDAwMDIwMjggMDAwMDAgbiAKMDAwMDAwMjEwMiAwMDAwMCBuIAowMDAwMDAyMTk1IDAwMDAwIG4gCjAwMDAwMDIzMTIgMDAwMDAgbiAKMDAwMDAwMjQxOSAwMDAwMCBuIAowMDAwMDAyNTI1IDAwMDAwIG4gCjAwMDAwMDI2MTcgMDAwMDAgbiAKMDAwMDAwMjcwOCAwMDAwMCBuIAowMDAwMDAzMjQ5IDAwMDAwIG4gCjAwMDAwMDM3NDEgMDAwMDAgbiAKMDAwMDAwNDczNyAwMDAwMCBuIAowMDAwMDA1ODA4IDAwMDAwIG4gCjAwMDAwMDYzNjEgMDAwMDAgbiAKdHJhaWxlcgo8PAovSUQgCls8MDBiOTE2NTYyNWJmZGIzMmUzMWNhZjAzOGViMDM5ZDk+PDAwYjkxNjU2MjViZmRiMzJlMzFjYWYwMzhlYjAzOWQ5Pl0KJSBSZXBvcnRMYWIgZ2VuZXJhdGVkIFBERiBkb2N1bWVudCAtLSBkaWdlc3QgKG9wZW5zb3VyY2UpCgovSW5mbyAxMiAwIFIKL1Jvb3QgMTEgMCBSCi9TaXplIDI2Cj4+CnN0YXJ0eHJlZgo2OTQ5CiUlRU9GCg==";
    // Tiny files for the test of the other kinds of document: a Word report with two headings, a second Word file, and an e-book of two chapters.
    private static final String DOCX_BASE64 = "UEsDBBQAAAAIABMwhV11Nojo7QAAABsCAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2RyU7DMBCGX8XytYodOCCEkvTAcgQO5QEsZ5JYeJNnWtq3Z9KUHlCBC0f7X77RTLPeBy92UNCl2MorVUsB0abexbGVb5un6lauu2ZzyICCrRFbORHlO63RThAMqpQhsjKkEgzxs4w6G/tuRtDXdX2jbYoEkSqaO2TXPMBgtp7E456/F2wBj1LcL8aZ1UqTs3fWEOt6F/tvlOpEUJw8enByGVdskPoiYVZ+BpxyL7yH4noQr6bQswns0h+p9LpPdhs4qX6vuTBnGgZn4Zyf23JJFhB5wcGrsxKMi6u/5kA6eMD/n2Lp/cLr47W7T1BLAwQUAAAACAATMIVdNlfe3KIAAAAYAQAACwAAAF9yZWxzLy5yZWxzjc87DsIwDAbgq0TeqQsDQqhpF4TUFZUDRImbRjQPJeF1ezIwUMTAaPv3Z7npHnZmN4rJeMdhXdXAyEmvjNMczsNxtYOubU40i1wSaTIhsbLiEocp57BHTHIiK1LlA7kyGX20IpcyagxCXoQm3NT1FuOnAUuT9YpD7NUa2PAM9I/tx9FIOnh5teTyjxNfiSKLqClzuPuoUL3bVWEB2wYXL7YvUEsDBBQAAAAIABMwhV1WodV4oAAAAAkBAAAcAAAAd29yZC9fcmVscy9kb2N1bWVudC54bWwucmVsc43PzwrCMAwG8FcpubtsHkRk3S4i7CrzAUqXdcP1D00V9/YWvDjw4PEj+X4hdfuyi3hS5Nk7CVVRgiCn/TA7I+HWX3ZHaJv6SotKeYOnObDIFccSppTCCZH1RFZx4QO5PBl9tCrlGA0Gpe/KEO7L8oDx24CtKbpBQuyGCkS/BvrH9uM4azp7/bDk0o8TyGldiLOooqEk4ZOL7AA2NW5+at5QSwMEFAAAAAgAEzCFXVi/cHqqAAAALgEAAA8AAAB3b3JkL3N0eWxlcy54bWyVjssOgjAQRX+lmb0UWBjTUNgZ3esHTKACCX2k01D5e4uiiQsX7mZy7j0zVXPXE5uVp9EaCUWWA1Omtd1oegnXy3F3gKauoqCwTIpYShsSUcIQghOcUzsojZRZp0xiN+s1hrT6nkfrO+dtq4iSTE+8zPM91zga+AhZFGFxSoJDj71HNwDb0LmTcFK4PlI8Cwb1mp9xStdfgBXA64pvjT+t5U9r+W19T1Q/AFBLAwQUAAAACAATMIVd7wunZiUBAABhAgAAEQAAAHdvcmQvZG9jdW1lbnQueG1snZLBTsMwDIZfxcqdptsBoWrtbtNOCMEQ56zx1ookjuK0oW9PG2BcYEJcbEW2P/u3s9m+WQMjBu7J1WJVlALQtaR7d67F82F3cye2zSZVmtrBoosw5zuuUi26GH0lJbcdWsUFeXRz7ETBqjg/w1kmCtoHapF5xlkj12V5K63qnViQR9LT4n02DyG7pzgZhFSNytRij2oZZCVks5GXnGzyIBV71WItfEDGMKJo9iocaQjwiJ5CXIpiLg0fgEu7a4xDh9B9cpJiOA48gTIGEuJrAfe9Q+Cu9wytsgi9A+U0MI7owOApFr+3vaZy/XeVL6hih+F/8nZ0BnJwGJC1moANJdQw88D3hiKDpuQKWLYw10SgUw4u4vM6WoMq/KRRfp1Ufn+X5h1QSwECFAMUAAAACAATMIVddTaI6O0AAAAbAgAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIABMwhV02V97cogAAABgBAAALAAAAAAAAAAAAAACAAR4BAABfcmVscy8ucmVsc1BLAQIUAxQAAAAIABMwhV1WodV4oAAAAAkBAAAcAAAAAAAAAAAAAACAAekBAAB3b3JkL19yZWxzL2RvY3VtZW50LnhtbC5yZWxzUEsBAhQDFAAAAAgAEzCFXVi/cHqqAAAALgEAAA8AAAAAAAAAAAAAAIABwwIAAHdvcmQvc3R5bGVzLnhtbFBLAQIUAxQAAAAIABMwhV3vC6dmJQEAAGECAAARAAAAAAAAAAAAAACAAZoDAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAABQAFAEABAADuBAAAAAA=";
    private static final String DOCX2_BASE64 = "UEsDBBQAAAAIABMwhV11Nojo7QAAABsCAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbK2RyU7DMBCGX8XytYodOCCEkvTAcgQO5QEsZ5JYeJNnWtq3Z9KUHlCBC0f7X77RTLPeBy92UNCl2MorVUsB0abexbGVb5un6lauu2ZzyICCrRFbORHlO63RThAMqpQhsjKkEgzxs4w6G/tuRtDXdX2jbYoEkSqaO2TXPMBgtp7E456/F2wBj1LcL8aZ1UqTs3fWEOt6F/tvlOpEUJw8enByGVdskPoiYVZ+BpxyL7yH4noQr6bQswns0h+p9LpPdhs4qX6vuTBnGgZn4Zyf23JJFhB5wcGrsxKMi6u/5kA6eMD/n2Lp/cLr47W7T1BLAwQUAAAACAATMIVdNlfe3KIAAAAYAQAACwAAAF9yZWxzLy5yZWxzjc87DsIwDAbgq0TeqQsDQqhpF4TUFZUDRImbRjQPJeF1ezIwUMTAaPv3Z7npHnZmN4rJeMdhXdXAyEmvjNMczsNxtYOubU40i1wSaTIhsbLiEocp57BHTHIiK1LlA7kyGX20IpcyagxCXoQm3NT1FuOnAUuT9YpD7NUa2PAM9I/tx9FIOnh5teTyjxNfiSKLqClzuPuoUL3bVWEB2wYXL7YvUEsDBBQAAAAIABMwhV1WodV4oAAAAAkBAAAcAAAAd29yZC9fcmVscy9kb2N1bWVudC54bWwucmVsc43PzwrCMAwG8FcpubtsHkRk3S4i7CrzAUqXdcP1D00V9/YWvDjw4PEj+X4hdfuyi3hS5Nk7CVVRgiCn/TA7I+HWX3ZHaJv6SotKeYOnObDIFccSppTCCZH1RFZx4QO5PBl9tCrlGA0Gpe/KEO7L8oDx24CtKbpBQuyGCkS/BvrH9uM4azp7/bDk0o8TyGldiLOooqEk4ZOL7AA2NW5+at5QSwMEFAAAAAgAEzCFXVi/cHqqAAAALgEAAA8AAAB3b3JkL3N0eWxlcy54bWyVjssOgjAQRX+lmb0UWBjTUNgZ3esHTKACCX2k01D5e4uiiQsX7mZy7j0zVXPXE5uVp9EaCUWWA1Omtd1oegnXy3F3gKauoqCwTIpYShsSUcIQghOcUzsojZRZp0xiN+s1hrT6nkfrO+dtq4iSTE+8zPM91zga+AhZFGFxSoJDj71HNwDb0LmTcFK4PlI8Cwb1mp9xStdfgBXA64pvjT+t5U9r+W19T1Q/AFBLAwQUAAAACAATMIVd+BNdl+8AAACEAQAAEQAAAHdvcmQvZG9jdW1lbnQueG1sfZDBbsMgDIZfxeK+kO4wTVFIb1UPO0xa9gA0cRIkwAi80L79SLZ1l2kXW+D///lMe7w6CyvGZMgrcahqAegHGo2flXjvTw/P4ti1uRlp+HDoGYrepyYrsTCHRso0LOh0qiigL7OJotNcjnGWmeIYIg2YUolzVj7W9ZN02nixRV5ovG097OU17u2NbxYhN6u2SpxRbyAHIbtW3jV72UGaFPSASoSICeOKouvNiNDri8W0OXj3xS/3/a3/As5mXiBrxggmgWZI5grGAy8IjqIvOBW8UP7WTGQt5SIEa5gLuZ62a0/kqz8A5M/W8vdHu09QSwECFAMUAAAACAATMIVddTaI6O0AAAAbAgAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIABMwhV02V97cogAAABgBAAALAAAAAAAAAAAAAACAAR4BAABfcmVscy8ucmVsc1BLAQIUAxQAAAAIABMwhV1WodV4oAAAAAkBAAAcAAAAAAAAAAAAAACAAekBAAB3b3JkL19yZWxzL2RvY3VtZW50LnhtbC5yZWxzUEsBAhQDFAAAAAgAEzCFXVi/cHqqAAAALgEAAA8AAAAAAAAAAAAAAIABwwIAAHdvcmQvc3R5bGVzLnhtbFBLAQIUAxQAAAAIABMwhV34E12X7wAAAIQBAAARAAAAAAAAAAAAAACAAZoDAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAABQAFAEABAAC4BAAAAAA=";
    private static final String EPUB_BASE64 = "UEsDBBQAAAAAAAAAIQBvYassFAAAABQAAAAIAAAAbWltZXR5cGVhcHBsaWNhdGlvbi9lcHViK3ppcFBLAwQUAAAACAATMIVdVE+LAZgAAADaAAAAFgAAAE1FVEEtSU5GL2NvbnRhaW5lci54bWxVjk0OwiAQha9C2JoW3RKgiYlrTTwBpVMlhRkC1OjtJS6q7l7yfr6nhmcM7AG5eELND/2eD0Y5wmo9Qv53WMti0XzNKMkWXyTaCEVWJykBTuTWCFjlJya3EW5UJqqzD1C+ks1rCF2y9a75+XS8XMVItPSUZs4iTN529ZVAc5tS8M7W9kIQjKm0jlvsDXYNw4VR4mdcbFDzBlBLAwQUAAAACAATMIVdBrd0hSoBAAA1AgAADgAAAE9FQlBTL2Jvb2sub3BmlZJBc4MgEIX/CsO1o8T20I6j5NY/kLQ9E1l1pwoU15j8+yLGmB57hPfex9sdiv2l79gZ/IDWlDxLd5yBqaxG05T84/ievPG9LJyqvlUDLJjNUPKWyOVCTNOUonZ1an0jnne7V2FdzTfay0wbDf6MkKAGQ1gj+JKj5rLogZRWpBZmrqs71o2+i0hdCeigD8FBZGkmQkpX+UZiqBfY6E1OMFA+tNZTcrbXULYQf8wxS0gdyGML7DA72efmXKTZVHlQZL08qJ59eSTw0bBez5ZOmWYMSQkmavdzIda5woTKYB1aySIw+lhWcdZ6qEtuDaSXlvqOsx40qoSuDoLuXIeVorA+EeWnsB0uHginlUCT/RdBbHUGhwYWZkAFbASq9Z2Hu1NM3vzi9gvkL1BLAwQUAAAACAATMIVd8k8+RKsAAADtAAAADwAAAE9FQlBTL29uZS54aHRtbFXOTQ6CMBAF4KtMureVuBFTyk4PIB6g2OEn1hZhsHB7h7By+V6+zBtdLm8PXxynPoZCZPIoAMMzuj60hXhU18NZlEZ3xIplmArREQ0XpVJKMp1kHFuV5Xmuls0Ipmid0dSTR3NHIj4EcSat9kqrHdTRrYyzf8NZD6bqEOpoCTw2BMTpM9sVuHA2BQm32fsJmuh9TOigJxjstMN6RPtKlnCUWg28tu+o7TnzA1BLAwQUAAAACAATMIVdPEUtqK0AAADuAAAADwAAAE9FQlBTL3R3by54aHRtbFWOMQ6DMAxFr2Jlb1LUpVQhlTp07UIPEIiBSNRBSdTA7WvE1PH7Pftb39fPDF+MyQdqRCXPApD64DyNjXi3z9NV3I2eMltsUmrElPNyU6qUIstFhjiqqq5rte6OYBWtMzr7PKN5LUhQbMao1THR6uBdcBu71Z/CUS/msQGFQJAnhD7YlBknsJw9wRhxg9kTSmh3HrFAmmxEB13ky2DJ8dYwIEqtFu47mtT+nfkBUEsBAhQDFAAAAAAAAAAhAG9hqywUAAAAFAAAAAgAAAAAAAAAAAAAAIABAAAAAG1pbWV0eXBlUEsBAhQDFAAAAAgAEzCFXVRPiwGYAAAA2gAAABYAAAAAAAAAAAAAAIABOgAAAE1FVEEtSU5GL2NvbnRhaW5lci54bWxQSwECFAMUAAAACAATMIVdBrd0hSoBAAA1AgAADgAAAAAAAAAAAAAAgAEGAQAAT0VCUFMvYm9vay5vcGZQSwECFAMUAAAACAATMIVd8k8+RKsAAADtAAAADwAAAAAAAAAAAAAAgAFcAgAAT0VCUFMvb25lLnhodG1sUEsBAhQDFAAAAAgAEzCFXTxFLaitAAAA7gAAAA8AAAAAAAAAAAAAAIABNAMAAE9FQlBTL3R3by54aHRtbFBLBQYAAAAABQAFADABAAAOBAAAAAA=";

    @Rule
    public GrantPermissionRule notifications = GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS);

    /** Set while the screen is off: no activity is "resumed" then, but the app is still there. */
    private MainActivity pinned;

    private MainActivity current() {
        if (pinned != null) return pinned;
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

    /** Runs a command as the tablet's shell (as `adb shell` would) and returns what it printed. */
    private static String shell(String cmd) throws Exception {
        android.os.ParcelFileDescriptor pfd = InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand(cmd);
        try (java.io.InputStream in = new android.os.ParcelFileDescriptor.AutoCloseInputStream(pfd)) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        }
    }

    /** The notification with the play, pause and skip buttons, or null. */
    private android.service.notification.StatusBarNotification mediaNote() {
        android.app.NotificationManager nm = (android.app.NotificationManager) current().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
        for (android.service.notification.StatusBarNotification n : nm.getActiveNotifications()) if (n.getId() == 42) return n;
        return null;
    }

    /** Presses a button of that notification, as a tap on the lock screen or in the notification shade does. */
    private void pressMedia(String label) throws Exception {
        android.service.notification.StatusBarNotification n = mediaNote();
        assertNotNull("the media notification is showing", n);
        for (android.app.Notification.Action a : n.getNotification().actions) {
            if (label.contentEquals(a.title)) {
                a.actionIntent.send();
                return;
            }
        }
        fail("No button “" + label + "” on the media notification");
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

            // ---- the very first start: a short tour, which can be skipped ----
            String tour = waitFor("the first-time tour", "(function(){var d=document.querySelector('dialog.tour-dialog[open]');return d&&d.querySelector('h2').textContent})()", 20_000);
            assertEquals("Welcome to ReadAloud", tour);
            String welcome = decode(eval("return document.querySelector('dialog.tour-dialog .tour-text').innerText"));
            assertTrue(welcome, welcome.contains("stays on this tablet"));
            click(".tour-next");
            assertEquals("\"Add something to read\"", eval("return document.querySelector('dialog.tour-dialog h2').textContent"));
            click(".tour-skip");
            waitFor("the tour to close", "!document.querySelector('dialog.tour-dialog')", 5_000);
            String firstScreen = decode(eval("return document.querySelector('.empty')?document.querySelector('.empty').innerText:''"));
            assertTrue(firstScreen, firstScreen.contains("Tap “Add”"));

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

            // ---- the text is read again: the audio that took so long to make must stay ----
            eval("document.querySelector('.card .card-head .icon-btn').click();return 1;");
            waitFor("the card menu", "document.querySelector('.menu-dialog .menu-item')", 10_000);
            eval("[].forEach.call(document.querySelectorAll('.menu-dialog .menu-item'),function(b){if(/Redo text extraction/.test(b.textContent))b.click();});return 1;");
            waitFor("the text to be read again", "[].some.call(document.querySelectorAll('.toast'),function(t){return /extracted again/.test(t.textContent)})", 120_000);
            Thread.sleep(1500);
            PrepCore.Status reread = Prep.get(current()).core.statuses().get(0);
            System.out.println("READALOUD after re-reading: " + reread.state + " " + reread.done + "/" + reread.total);
            assertEquals("every prepared sentence is still prepared after the text was read again", st.done, reread.done);
            assertEquals("done", reread.state);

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
        for (int attempt = 1; ; attempt++) {
            awaitFront();
            try {
                dragOnce(toolType, x0, y0, x1, y1);
                return;
            } catch (IllegalArgumentException | SecurityException e) {
                // Something of the system (a message, a notification sliding in) lay over the app at that
                // moment, so Android refused the touch. Say what it was, clear it away and try again.
                StringBuilder seen = new StringBuilder();
                for (String l : shell("dumpsys window windows").split("\n")) {
                    if (l.contains("mCurrentFocus") || l.contains("mFocusedApp") || (l.contains("Window #") && !l.contains("readaloud"))) seen.append(l.trim()).append(" ; ");
                }
                System.out.println("READALOUD touch refused (try " + attempt + "): " + e.getMessage() + " :: " + seen);
                if (attempt >= 4) throw e;
                shell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS");
                shell("cmd statusbar collapse");
                Thread.sleep(2500);
            }
        }
    }

    /** Waits until the app's own window is the one in front (it takes the touches). */
    private void awaitFront() throws Exception {
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        final boolean[] front = new boolean[1];
        for (int i = 0; i < 40; i++) {
            MainActivity a = current();
            if (a != null) inst.runOnMainSync(() -> front[0] = a.hasWindowFocus());
            if (front[0]) return;
            Thread.sleep(250);
        }
        System.out.println("READALOUD the app's window is not in front");
    }

    private void dragOnce(int toolType, double x0, double y0, double x1, double y1) throws Exception {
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
            try {
                inst.sendPointerSync(ev);
            } catch (IllegalArgumentException | SecurityException e) {
                // A stroke that had begun is called off, so that the next try starts clean.
                if (i > 0) {
                    MotionEvent cancel = MotionEvent.obtain(down, SystemClock.uptimeMillis(), MotionEvent.ACTION_CANCEL, 1,
                        new MotionEvent.PointerProperties[] {pp}, new MotionEvent.PointerCoords[] {pc}, 0, 0, 1f, 1f, 0, 0, source, 0);
                    try { inst.sendPointerSync(cancel); } catch (RuntimeException ignored) { }
                    cancel.recycle();
                }
                throw e;
            } finally {
                ev.recycle();
            }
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

    @Test
    public void f_listening_partsLeftOut_controlsOutsideTheApp_screenOff_andSleepTimer() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            addPdf(PDF3_BASE64, "report.pdf");
            String card = "[].filter.call(document.querySelectorAll('.card'),function(c){return /Liquidity Report/.test(c.textContent)})[0]";
            waitFor("the report", card, 60_000);
            // Its audio is prepared by itself (a voice was chosen in the first test).
            String ready = waitFor("the report's audio", "/Audio ready/.test(" + card + ".querySelector('.prep').textContent) && " + card + ".querySelector('.prep').textContent", 600_000);
            PrepCore core = Prep.get(current()).core;
            PrepCore.Status job = null;
            for (PrepCore.Status s : core.statuses()) if (s.title.contains("Liquidity")) job = s;
            assertNotNull("the report has a job", job);
            assertEquals("done", job.state);
            final String doc = job.doc;
            final String voice = job.voice;
            System.out.println("READALOUD report: " + ready + " | " + job.done + "/" + job.total);

            // ---- open it as text: the parts the voice leaves out are grey ----
            eval(card + ".querySelector('.card-title').click();return 1;");
            waitFor("the document", "document.querySelector('.reader-text .s, .pv-page')", 60_000);
            eval("if(!document.querySelector('.reader-text')){var b=document.querySelector('.topbar [aria-label=\"Switch to text view\"]');if(b)b.click();}return 1;");
            String grey = waitFor("the left-out parts in grey", "(function(){var q=document.querySelectorAll('.reader-text p.quiet');"
                + "return q.length>=8?('grey paragraphs:'+q.length+' | '+[].map.call(q,function(x){return x.textContent.slice(0,14)}).join(' / ')):null})()", 30_000);
            System.out.println("READALOUD left out: " + grey);
            assertTrue(grey, grey.contains("Contents") && grey.contains("Table 1") && grey.contains("References") && grey.contains("1 This is the"));
            String find = "(function(t){var e=document.querySelectorAll('.reader-text .s'),at=-1;for(var i=0;i<e.length;i++)if(e[i].textContent.indexOf(t)>=0)at=Number(e[i].dataset.s);return at})";
            int cite = (int) num(find + "('lifeblood')");
            int plain = (int) num(find + "('Each chapter can be read')");
            int foot = (int) num(find + "('first footnote')");
            int chapter1 = (int) num(find + "('1 Why liquidity matters')");
            assertTrue("sentences found: " + cite + " " + plain + " " + foot + " " + chapter1, cite > 0 && plain > 0 && foot > cite && chapter1 > plain && chapter1 < cite);

            // What was stored: nothing for a footnote; the sentence with a citation is marked as said differently.
            assertNull("no audio was made for a footnote", core.getClip(doc, voice, foot));
            PrepCore.ClipResult plainClip = core.getClip(doc, voice, plain);
            PrepCore.ClipResult citeClip = core.getClip(doc, voice, cite);
            assertNotNull(plainClip);
            assertNotNull(citeClip);
            assertEquals("an ordinary sentence is stored as written", "", plainClip.key);
            assertTrue("the sentence without its citation has its own mark: " + citeClip.key, citeClip.key.matches("[0-9a-f]{8}"));
            long plainMade = plainClip.clip.file.lastModified();
            long citeMade = citeClip.clip.file.lastModified();

            // ---- play with the natural voice: the controls appear outside the app ----
            click("[aria-label='Reading settings']");
            waitFor("settings", "document.querySelector('.sheet input[name=engine][value=builtin]')", 10_000);
            click(".sheet input[name=engine][value=builtin]");
            click(".sheet [aria-label='Close']");
            eval("var s=document.querySelector('.seek');s.value=0;s.dispatchEvent(new Event('input'));return 1;");
            String playing = "document.querySelector('.play-btn').getAttribute('aria-label')==='Pause'";
            String paused = "document.querySelector('.play-btn').getAttribute('aria-label')==='Play'";
            String at = "Number(document.querySelector('.seek').value)";
            click(".play-btn");
            waitFor("playback to start", playing, 30_000);
            long end = System.currentTimeMillis() + 15_000;
            while ((!PlaybackService.isRunning() || mediaNote() == null) && System.currentTimeMillis() < end) Thread.sleep(250);
            assertTrue("the playback service is running", PlaybackService.isRunning());
            android.service.notification.StatusBarNotification note = mediaNote();
            assertNotNull("the media notification is showing", note);
            android.app.Notification nf = note.getNotification();
            StringBuilder buttons = new StringBuilder();
            for (android.app.Notification.Action a : nf.actions) buttons.append(a.title).append(" | ");
            System.out.println("READALOUD media notification: " + nf.extras.getCharSequence(android.app.Notification.EXTRA_TITLE) + " — "
                + nf.extras.getCharSequence(android.app.Notification.EXTRA_TEXT) + " — " + buttons);
            assertEquals("Liquidity Report", String.valueOf(nf.extras.getCharSequence(android.app.Notification.EXTRA_TITLE)));
            assertEquals("Previous chapter | Back 30 seconds | Pause | Forward 30 seconds | Next chapter | ", buttons.toString());
            assertNotNull("it is a media notification tied to the media session", nf.extras.getParcelable(android.app.Notification.EXTRA_MEDIA_SESSION));
            for (String line : shell("dumpsys media_session").split("\n")) {
                if (line.contains("readaloud") || line.contains("state=PlaybackState") || line.contains("Media button session")) System.out.println("READALOUD media session: " + line.trim());
            }

            try {
                // ---- the buttons on the notification / lock screen ----
                pressMedia("Pause");
                waitFor("pause from the notification", paused, 15_000);
                end = System.currentTimeMillis() + 10_000;
                String third = "";
                while (System.currentTimeMillis() < end && !"Play".equals(third)) {
                    Thread.sleep(250);
                    note = mediaNote();
                    third = note == null ? "" : String.valueOf(note.getNotification().actions[2].title);
                }
                assertEquals("the notification offers Play while paused", "Play", third);
                pressMedia("Play");
                waitFor("play from the notification", playing, 15_000);
                pressMedia("Next chapter");
                String jumped = waitFor("the next chapter from the notification", "(function(){var i=" + at + ";return i>=" + chapter1 + "&&i<=" + (chapter1 + 4) + "?('at '+i+' '+document.querySelector('.player-status').textContent):null})()", 15_000);
                System.out.println("READALOUD next chapter: " + jumped + " (chapter 1 starts at " + chapter1 + ")");

                // ---- headphone buttons: pause, play, and "next" = 30 seconds on ----
                shell("input keyevent 127");
                waitFor("pause from a headphone button", paused, 15_000);
                shell("input keyevent 126");
                waitFor("play from a headphone button", playing, 15_000);
                int before = (int) num(at);
                shell("input keyevent 87");
                String skipped = waitFor("30 seconds forward from a headphone button", "(function(){var i=" + at + ";return i>=" + (before + 3) + "?('from " + before + " to '+i):null})()", 15_000);
                System.out.println("READALOUD headphone next: " + skipped);
                waitFor("reading to carry on after the skip", playing, 15_000);

                // ---- the screen goes off: reading carries on ----
                pinned = current();
                shell("input keyevent 223");
                Thread.sleep(3000);
                android.os.PowerManager pm = (android.os.PowerManager) pinned.getSystemService(android.content.Context.POWER_SERVICE);
                boolean off = !pm.isInteractive();
                int dark = (int) num(at);
                String went = waitFor("reading to carry on with the screen off", "(function(){var i=" + at + ";return i>=" + (dark + 2) + "?('from " + dark + " to '+i):null})()", 120_000);
                System.out.println("READALOUD screen off: " + off + "; read on " + went + "; still playing " + eval("return " + playing));
                assertTrue("the screen was off", off);
            } finally {
                shell("input keyevent 224");
                shell("wm dismiss-keyguard");
                shell("input keyevent 82");
                pinned = null;
            }
            end = System.currentTimeMillis() + 30_000;
            while (current() == null && System.currentTimeMillis() < end) Thread.sleep(300);
            assertNotNull("the app is on screen again", current());
            if ("true".equals(eval("return " + playing))) click(".play-btn");
            waitFor("paused", paused, 10_000);

            // ---- citations are read after all: only the sentences that have one are made again ----
            click("[aria-label='Reading settings']");
            waitFor("the switches", "document.querySelector('.leave-out .switch[aria-label=\"Leave out references in brackets\"]')", 10_000);
            assertEquals("true", eval("return document.querySelector('.leave-out .switch[aria-label=\"Leave out references in brackets\"]').checked"));
            click(".leave-out .switch[aria-label='Leave out references in brackets']");
            String fixes = eval("return document.querySelector('.fixes') ? document.querySelector('.fixes').textContent.slice(0,60) : null");
            assertTrue("the pronunciation list is in the settings: " + fixes, fixes != null && fixes.contains("Pronunciation"));
            click(".sheet [aria-label='Close']");
            eval("var s=document.querySelector('.seek');s.value=" + cite + ";s.dispatchEvent(new Event('input'));return 1;");
            click(".play-btn");
            waitFor("the sentence with its citation to be made again and read", at + " > " + cite, 240_000);
            click(".play-btn");
            PrepCore.ClipResult again = core.getClip(doc, voice, cite);
            assertNotNull("the sentence was made again", again);
            assertEquals("it is now stored as written", "", again.key);
            assertTrue("its audio is new", again.clip.file.lastModified() > citeMade);
            assertEquals("a sentence without a citation was not touched", plainMade, core.getClip(doc, voice, plain).clip.file.lastModified());
            end = System.currentTimeMillis() + 240_000;
            PrepCore.Status after = core.statusOf(doc);
            while (!"done".equals(after.state) && System.currentTimeMillis() < end) {
                Thread.sleep(1000);
                after = core.statusOf(doc);
            }
            System.out.println("READALOUD after the change: job " + after.state + " " + after.done + "/" + after.total);
            assertEquals("the other changed sentences were made again in the background", "done", after.state);
            assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));

            // ---- the sleep timer ----
            click(".icon-btn.sleep");
            waitFor("the sleep timer choices", "document.querySelectorAll('.sleep-pop .chip').length===5", 10_000);
            click(".sleep-pop [data-sleep='15']");
            String timer = waitFor("the timer on its button", "(function(){var b=document.querySelector('.icon-btn.sleep');return /15m/.test(b.textContent)&&b.getAttribute('aria-pressed')==='true'?b.getAttribute('aria-label'):null})()", 10_000);
            System.out.println("READALOUD sleep timer: " + timer);
            waitFor("the choices to close", "!document.querySelector('.sleep-pop')", 10_000);
            click(".icon-btn.sleep");
            waitFor("the sleep timer choices", "document.querySelectorAll('.sleep-pop .chip').length===5", 10_000);
            click(".sleep-pop [data-sleep='off']");
            waitFor("the timer to be off", "document.querySelector('.icon-btn.sleep').getAttribute('aria-pressed')==='false'", 10_000);

            // ---- leaving the document takes the controls away ----
            click(".topbar [aria-label='Back to library']");
            end = System.currentTimeMillis() + 20_000;
            while ((PlaybackService.isRunning() || mediaNote() != null) && System.currentTimeMillis() < end) Thread.sleep(250);
            assertFalse("the playback service has stopped", PlaybackService.isRunning());
            assertNull("the media notification is gone", mediaNote());
        }
    }

    /** The documents and marks the app holds, as one line of text (to compare before and after). */
    private String snapshot() throws Exception {
        eval("window.__snap=null;var r=indexedDB.open('readaloud');r.onsuccess=function(){var t=r.result.transaction(['docs','annotations']);"
            + "var a=t.objectStore('docs').getAll(),b=t.objectStore('annotations').getAll();t.oncomplete=function(){window.__snap=JSON.stringify({"
            + "docs:a.result.map(function(x){return [x.id,x.title,x.folder||null,x.position,Math.round(x.progress*1000),(x.bookmarks||[]).length,x.view||null,x.bionic,!!x.cover]}).sort(),"
            + "marks:b.result.map(function(m){return [m.id,m.docId,m.kind||null,m.quote,m.comment]}).sort()})}};return 1;");
        return waitFor("the list of documents and marks", "window.__snap", 20_000);
    }

    @Test
    public void g_library_folders_search_backup_andRestore() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            waitFor("the documents of the earlier tests", "document.querySelectorAll('.grid .card').length>=3", 60_000);
            String report = "[].filter.call(document.querySelectorAll('.grid .card'),function(c){return /Liquidity Report/.test(c.textContent)})[0]";
            // The memo of the first tests carries the highlights made there.
            String memo = "[].filter.call(document.querySelectorAll('.grid .card'),function(c){return c.querySelector('.card-title').textContent==='App Test Memo'})[0]";
            waitFor("the memo", memo, 30_000);

            // ---- a folder, filled from the list of documents ----
            click(".chip.add");
            waitFor("the name box", "document.querySelector('.dialog input.text-input')", 10_000);
            eval("var i=document.querySelector('.dialog input.text-input');i.value='  Board   papers ';i.form.requestSubmit();return 1;");
            waitFor("the new, empty folder", "(function(){var e=document.querySelector('.empty');return e&&/“Board papers” is empty/.test(e.textContent)})()", 10_000);
            click(".empty .btn.primary");
            waitFor("the list to tick", "document.querySelectorAll('.pick-row').length>=3", 10_000);
            eval("[].forEach.call(document.querySelectorAll('.pick-row'),function(r){if(/Liquidity Report|^App Test Memo$/.test(r.querySelector('strong').textContent))r.querySelector('input').click()});"
                + "document.querySelector('.dialog .dialog-actions .btn.primary').click();return 1;");
            waitFor("the folder to show only its documents", "document.querySelectorAll('.grid .card').length===2 && " + report + " && " + memo, 15_000);
            String chips = waitFor("the folder row", "[].map.call(document.querySelectorAll('.lib-folders .chip'),function(c){return c.textContent+(c.getAttribute('aria-pressed')==='true'?'*':'')}).join(' | ')", 10_000);
            System.out.println("READALOUD folders: " + chips);
            assertTrue(chips, chips.contains("Board papers2*") && chips.contains("Not in a folder"));

            // ---- search looks through every folder ----
            eval("var s=document.querySelector('.lib-search');s.value='MEMO';s.dispatchEvent(new Event('input'));return 1;");
            String found = waitFor("the search result", "(function(){var h=document.querySelector('.lib-heading:not([hidden])');return h&&/match/.test(h.textContent)?h.textContent+' :: '+[].map.call(document.querySelectorAll('.grid .card-title'),function(t){return t.textContent}).join(' / '):null})()", 10_000);
            System.out.println("READALOUD search: " + found);
            assertTrue(found, found.contains("App Test Memo") && !found.contains("Liquidity"));
            eval("var s=document.querySelector('.lib-search');s.value='';s.dispatchEvent(new Event('input'));document.querySelector('.lib-folders .chip').click();return 1;");
            waitFor("all documents again", "document.querySelectorAll('.grid .card').length>=3", 10_000);
            eval("var s=document.querySelector('.lib-sort');s.value='title';s.dispatchEvent(new Event('change'));return 1;");
            String order = waitFor("the documents by title", "[].map.call(document.querySelectorAll('.grid .card-title'),function(t){return t.textContent}).join(' / ')", 10_000);
            System.out.println("READALOUD by title: " + order);
            assertTrue(order, order.indexOf("App Test Memo") < order.indexOf("Liquidity Report"));

            // ---- space used, and deleting one document's prepared audio ----
            click(".storage-btn");
            String totals = waitFor("the space used", "(function(){var t=document.querySelector('.store-totals');return t&&!/Working/.test(t.textContent)?t.innerText.replace(/\\n+/g,' | '):null})()", 60_000);
            System.out.println("READALOUD space: " + totals);
            assertTrue(totals, totals.contains("Prepared audio") && totals.contains("Voices") && totals.contains("Free on the tablet"));
            String row = "[].filter.call(document.querySelectorAll('.store-doc'),function(r){return /Liquidity Report/.test(r.textContent)})[0]";
            String usage = waitFor("the report's row", row + "&&" + row + ".innerText", 10_000);
            System.out.println("READALOUD report row: " + usage.replace('\n', ' '));
            assertTrue("the report's prepared audio is counted: " + usage, usage.matches("(?s).*audio \\d.*"));
            PrepCore core = Prep.get(current()).core;
            String doc = null;
            for (PrepCore.Status st : core.statuses()) if (st.title.contains("Liquidity")) doc = st.doc;
            assertNotNull("the report has prepared audio", doc);
            assertTrue("its audio takes space", core.audioUsage().get(doc) != null && core.audioUsage().get(doc) > 1000);
            eval(row + ".querySelector('.btn').click();return 1;");
            waitFor("the question", "document.querySelector('.dialog .btn.danger')", 10_000);
            click(".dialog .btn.danger");
            waitFor("the audio to be gone", row + "&&/no prepared audio/.test(" + row + ".textContent)", 30_000);
            Long left = core.audioUsage().get(doc);
            assertTrue("the audio files are deleted", left == null || left == 0);

            // ---- back up ----
            String before = snapshot();
            System.out.println("READALOUD before the backup: " + before);
            assertTrue("there are marks to back up", before.contains("\"marks\":[["));
            click(".store-backup .btn.primary");
            String outcome = waitFor("the backup", "(function(){var o=document.querySelector('.store-outcome');return o&&!o.hidden?o.className+' '+o.innerText.replace(/\\n+/g,' | '):null})()", 180_000);
            System.out.println("READALOUD backup: " + outcome);
            assertTrue(outcome, outcome.contains("ok") && outcome.contains("Downloads") && outcome.contains("Send a copy"));
            String last = decode(eval("return document.querySelector('.store-last').textContent"));
            assertTrue(last, last.contains("Last backup: today"));

            // The file is a real ZIP that the tablet itself can open, with the PDFs inside.
            ContentResolver cr = current().getContentResolver();
            Uri zipUri = null;
            try (Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[] {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE},
                    MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?", new String[] {"ReadAloud backup%"}, MediaStore.MediaColumns._ID + " DESC")) {
                assertTrue("the backup file is in Downloads", c != null && c.moveToFirst());
                zipUri = android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getLong(0));
                System.out.println("READALOUD backup file: " + c.getString(1) + " " + c.getLong(2) + " bytes");
                assertTrue(c.getString(1), c.getString(1).matches("ReadAloud backup \\d{4}-\\d\\d-\\d\\d.*\\.zip"));
            }
            java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
            try (java.io.InputStream in = cr.openInputStream(zipUri)) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) bytes.write(buf, 0, n);
            }
            byte[] zip = bytes.toByteArray();
            java.util.List<String> names = new java.util.ArrayList<>();
            int pdfs = 0;
            try (java.util.zip.ZipInputStream z = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(zip))) {
                byte[] buf = new byte[8192];
                java.util.zip.ZipEntry e;
                while ((e = z.getNextEntry()) != null) {
                    long size = 0;
                    int n;
                    while ((n = z.read(buf)) > 0) size += n; // reading to the end also checks the entry's checksum
                    names.add(e.getName());
                    if (e.getName().startsWith("documents/") && e.getName().endsWith(".pdf")) {
                        pdfs++;
                        assertTrue(e.getName() + " has content", size > 500);
                    }
                }
            }
            System.out.println("READALOUD backup holds: " + names);
            assertTrue(names.toString(), names.contains("ReadAloud backup.json") && names.contains("settings.json") && names.contains("How to use this backup.txt"));
            assertTrue("every document's PDF is inside: " + names, pdfs >= 3 && names.contains("documents/Liquidity Report.pdf") && names.contains("documents/App Test Memo.pdf"));
            click(".sheet-head .icon-btn");

            // ---- lose a document, then bring it back from the file ----
            eval(memo + ".querySelector('.card-head .icon-btn').click();return 1;");
            waitFor("the card menu", "document.querySelector('.menu-dialog .menu-item.danger')", 10_000);
            click(".menu-dialog .menu-item.danger");
            waitFor("the question", "document.querySelector('.dialog .btn.danger')", 10_000);
            click(".dialog .btn.danger");
            waitFor("the memo to be gone", "!(" + memo + ")", 20_000);
            String without = snapshot();
            assertFalse("its highlights are gone with it", without.contains("App Test Memo"));

            click(".storage-btn");
            waitFor("the backup panel", "document.querySelector('.sheet input[type=file]')", 10_000);
            String b64 = android.util.Base64.encodeToString(zip, android.util.Base64.NO_WRAP);
            eval("window.__zip='';return 1;");
            for (int o = 0; o < b64.length(); o += 40_000) eval("window.__zip+='" + b64.substring(o, Math.min(b64.length(), o + 40_000)) + "';return 1;");
            eval("var b=atob(window.__zip);var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);"
                + "var f=new File([u],'ReadAloud backup.zip',{type:'application/zip'});var dt=new DataTransfer();dt.items.add(f);"
                + "var inp=document.querySelector('.sheet input[type=file]');inp.files=dt.files;inp.dispatchEvent(new Event('change'));return 'ok';");
            String ask = waitFor("the question before restoring", "document.querySelector('.restore-confirm')&&document.querySelector('.restore-confirm').innerText.replace(/\\n+/g,' | ')", 60_000);
            System.out.println("READALOUD restore asks: " + ask);
            assertTrue(ask, ask.contains("1 document is not on this tablet") && ask.contains("Nothing that is on this tablet now is removed"));
            assertEquals("the settings are left alone unless asked", "false", eval("return document.querySelector('.restore-confirm .switch').checked"));
            click(".restore-confirm .btn.primary");
            String result = waitFor("the result", "(function(){var h=[].filter.call(document.querySelectorAll('.dialog h2'),function(x){return /Backup restored|could not/.test(x.textContent)})[0];"
                + "return h?h.parentElement.innerText.replace(/\\n+/g,' | '):null})()", 120_000);
            System.out.println("READALOUD restored: " + result);
            assertTrue(result, result.contains("Backup restored") && result.contains("1 document added") && result.contains("brought back") && result.contains("Prepare its audio now"));
            String after = snapshot();
            assertEquals("everything is back exactly as it was", before, after);

            // The restored document sits in its folder again and its audio can be prepared again.
            eval("[].forEach.call(document.querySelectorAll('.dialog .dialog-actions .btn'),function(b){if(/Prepare its audio now/.test(b.textContent))b.click()});return 1;");
            waitFor("the panel to be usable again", "!document.querySelector('.store-backup .btn.primary').disabled", 20_000);
            click(".sheet-head .icon-btn");
            String back = waitFor("the restored card", memo + "&&" + memo + ".innerText.replace(/\\n+/g,' | ')", 30_000);
            System.out.println("READALOUD restored card: " + back);
            assertTrue(back, back.contains("Board papers"));
            String prep = waitFor("its audio being prepared again", "(function(){var c=" + memo + ";var t=c&&c.querySelector('.prep').textContent;return t&&/Preparing|Waiting|Audio ready|%/.test(t)?t:null})()", 120_000);
            System.out.println("READALOUD restored audio: " + prep);
            // It opens, and its highlights are on the page again.
            eval(memo + ".querySelector('.card-title').click();return 1;");
            showPages();
            String shown = waitFor("the restored marks on the page", "(function(){var h=document.querySelectorAll('.pv-ann.k-highlight').length;return h>=1?h+' highlighted pieces':null})()", 60_000);
            System.out.println("READALOUD restored marks: " + shown);
            cr.delete(zipUri, null, null);
        }
    }

    /** The newest file in Downloads whose name fits the pattern: its address, and its name and size for the log. */
    private Uri newestDownload(String like, String[] nameOut) {
        ContentResolver cr = current().getContentResolver();
        try (Cursor c = cr.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, new String[] {MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE},
                MediaStore.MediaColumns.DISPLAY_NAME + " LIKE ?", new String[] {like}, MediaStore.MediaColumns._ID + " DESC")) {
            if (c == null || !c.moveToFirst()) return null;
            nameOut[0] = c.getString(1) + " " + c.getLong(2) + " bytes";
            return android.content.ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getLong(0));
        }
    }

    private byte[] readAll(Uri uri) throws Exception {
        java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
        try (java.io.InputStream in = current().getContentResolver().openInputStream(uri)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) bytes.write(buf, 0, n);
        }
        return bytes.toByteArray();
    }

    /** Opens the summary dialog, chooses the kind of file and the order, saves, and returns the message shown. */
    private String saveSummary(String format, String order) throws Exception {
        eval("[].forEach.call(document.querySelectorAll('.toast'),function(t){t.remove()});return 1;");
        click(".notes-summary");
        waitFor("the summary dialog", "document.querySelector('.summary-dialog .chip')", 10_000);
        String pick = "[].forEach.call(document.querySelectorAll('.summary-dialog .chip'),function(c){if(c.textContent===%s)c.click()});";
        eval(String.format(pick, quote(format)) + String.format(pick, quote(order)) + "return 1;");
        String pressed = decode(eval("return [].map.call(document.querySelectorAll('.summary-dialog .chip[aria-pressed=true]'),function(c){return c.textContent}).join(' + ')"));
        assertEquals(format + " + " + order, pressed);
        click(".summary-dialog .btn.primary");
        return waitFor("the summary to be saved", "[].map.call(document.querySelectorAll('.toast'),function(t){return t.textContent}).filter(function(t){return /Saved|could not/.test(t)})[0]", 60_000);
    }

    @Test
    public void h_notes_search_colourMeanings_andSummaryAsWordPdfAndText() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            String memo = "[].filter.call(document.querySelectorAll('.grid .card'),function(c){return c.querySelector('.card-title').textContent==='App Test Memo'})[0]";
            waitFor("the memo", memo, 60_000);
            eval(memo + ".querySelector('.card-title').click();return 1;");
            waitFor("the document", "document.querySelector('.reader-text .s, .pv-page')", 60_000);
            eval("if(!document.querySelector('.notes-open'))document.querySelector('.icon-btn.with-count').click();return 1;");
            String list = "[].map.call(document.querySelectorAll('.notes-open .note'),function(x){return x.querySelector('.note-quote').textContent+' ['+x.querySelector('.note-meta').textContent+']'+(x.querySelector('.note-comment')?' «'+x.querySelector('.note-comment').textContent+'»':'')}).join(' / ')";
            String notes = waitFor("the notes of the memo", "document.querySelectorAll('.notes-open .note').length>=2&&" + list, 30_000);
            System.out.println("READALOUD notes: " + notes);
            assertTrue(notes, notes.contains("Cash stayed strong.") && notes.contains("Page 1 · Yellow"));

            // ---- write a note on one mark, then find it by a word of the note ----
            eval("var n=[].filter.call(document.querySelectorAll('.notes .note'),function(x){return /Cash stayed strong/.test(x.textContent)})[0];n.querySelector('.note-tools .icon-btn').click();return 1;");
            waitFor("the note dialog", "document.querySelector('dialog textarea')", 10_000);
            eval("document.querySelector('dialog textarea').value='Ask the board about the buffer';document.querySelector('dialog form .btn.primary').click();return 1;");
            waitFor("the written note in the list", "(function(){var c=document.querySelector('.notes .note-comment');return c&&c.textContent})()", 10_000);
            String type = "var i=document.querySelector('.notes-search');i.value=%s;i.dispatchEvent(new Event('input'));return 1;";
            eval(String.format(type, quote("BOARD buffer")));
            String found = waitFor("the search result", "(function(){var s=document.querySelector('.notes-shown');return s.hidden?null:s.textContent+' :: '+" + list + "})()", 10_000);
            System.out.println("READALOUD notes search: " + found);
            assertTrue(found, found.startsWith("Showing 1 of ") && found.contains("Cash stayed strong.") && found.contains("Ask the board"));
            eval(String.format(type, quote("zebra")));
            String none = waitFor("nothing found", "(function(){var e=document.querySelector('.notes-list .notes-empty');return e&&e.innerText.replace(/\\n+/g,' | ')})()", 10_000);
            assertTrue(none, none.contains("Nothing found") && none.contains("zebra"));
            click(".notes-clear");
            eval("var k=document.querySelector('.notes-kind');k.value='written';k.dispatchEvent(new Event('change'));return 1;");
            String written = waitFor("only the marks with a note", "(function(){var s=document.querySelector('.notes-shown');return s.hidden?null:s.textContent+' :: '+" + list + "})()", 10_000);
            System.out.println("READALOUD with my notes: " + written);
            assertTrue(written, written.startsWith("Showing 1 of "));
            click(".notes-shown .link-btn");
            waitFor("all marks again", "document.querySelector('.notes-shown').hidden&&document.querySelectorAll('.notes .note').length>=2", 10_000);

            // ---- give yellow a meaning: it shows in the list, on the chip and where a colour is picked ----
            String chips = "[].map.call(document.querySelectorAll('.notes-chips .chip'),function(c){return c.textContent+(c.getAttribute('aria-pressed')==='true'?'*':'')}).join(' | ')";
            System.out.println("READALOUD colour chips: " + decode(eval("return " + chips)));
            click(".notes-meanings");
            String rows = waitFor("the colours to name", "[].map.call(document.querySelectorAll('.meaning-row'),function(r){return r.querySelector('.meaning-name').textContent}).join(',')", 10_000);
            assertTrue(rows, rows.startsWith("Yellow"));
            eval("document.querySelector('.meaning-row input').value='  Important ';return 1;");
            click(".meanings .btn.primary");
            String named = waitFor("the meaning in the notes list", "/Page 1 · Important/.test(document.querySelector('.notes-list').textContent)&&" + chips, 10_000);
            System.out.println("READALOUD named: " + named);
            assertTrue(named, named.startsWith("Important") && named.contains("Colour meanings"));
            eval("[].filter.call(document.querySelectorAll('.notes-chips .chip'),function(c){return /^Important/.test(c.textContent)})[0].click();return 1;");
            String byColour = waitFor("the colour filter", "(function(){var s=document.querySelector('.notes-shown');return s.hidden?null:s.textContent})()", 10_000);
            assertTrue(byColour, byColour.startsWith("Showing "));
            click(".notes-shown .link-btn");
            showPages();
            tapVisible(".pv-page.drawn .pv-text span");
            String dots = waitFor("the highlight popup", "(function(){var p=document.querySelector('.ann-pop');return p&&!p.hidden&&[].map.call(p.querySelectorAll('.ann-dot'),function(d){return d.getAttribute('aria-label')}).join(',')+' :: '+(p.querySelector('.colour-legend')?p.querySelector('.colour-legend').textContent:'')})()", 10_000);
            System.out.println("READALOUD popup with meanings: " + dots);
            assertTrue(dots, dots.contains("Yellow highlight: Important") && dots.endsWith(":: Important"));
            eval("document.querySelector('.topbar').dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}));return 1;");
            waitFor("the popup to close", "document.querySelector('.ann-pop').hidden", 10_000);

            // ---- the summary as a Word document, a PDF and a text file ----
            ContentResolver cr = current().getContentResolver();
            String[] name = new String[1];
            String word = saveSummary("Word", "By colour");
            System.out.println("READALOUD summary (Word): " + word);
            assertTrue(word, word.contains("App Test Memo - notes.docx") && word.contains("Downloads"));
            Uri docx = newestDownload("App Test Memo - notes%.docx", name);
            assertNotNull("the Word summary is in Downloads", docx);
            System.out.println("READALOUD summary file: " + name[0]);
            String document = null;
            java.util.List<String> parts = new java.util.ArrayList<>();
            try (java.util.zip.ZipInputStream z = new java.util.zip.ZipInputStream(new java.io.ByteArrayInputStream(readAll(docx)))) {
                byte[] buf = new byte[8192];
                java.util.zip.ZipEntry e;
                while ((e = z.getNextEntry()) != null) {
                    java.io.ByteArrayOutputStream one = new java.io.ByteArrayOutputStream();
                    int n;
                    while ((n = z.read(buf)) > 0) one.write(buf, 0, n);
                    parts.add(e.getName());
                    if (e.getName().equals("word/document.xml")) document = one.toString("UTF-8");
                }
            }
            System.out.println("READALOUD summary holds: " + parts);
            assertEquals("[Content_Types].xml", parts.get(0));
            assertTrue(parts.toString(), parts.contains("word/styles.xml") && parts.contains("_rels/.rels"));
            assertNotNull(document);
            // Android's own XML reader accepts it, and the words are all there.
            org.xmlpull.v1.XmlPullParser xml = android.util.Xml.newPullParser();
            xml.setInput(new java.io.StringReader(document));
            StringBuilder text = new StringBuilder();
            for (int ev = xml.getEventType(); ev != org.xmlpull.v1.XmlPullParser.END_DOCUMENT; ev = xml.next()) {
                if (ev == org.xmlpull.v1.XmlPullParser.TEXT) text.append(xml.getText()).append('|');
            }
            System.out.println("READALOUD summary says: " + text);
            String said = text.toString();
            assertTrue(said, said.contains("Notes: App Test Memo") && said.contains("Important") && said.contains("Cash stayed strong.") && said.contains("Ask the board about the buffer") && said.contains("Page 1"));

            String pdf = saveSummary("PDF", "By page");
            System.out.println("READALOUD summary (PDF): " + pdf);
            assertTrue(pdf, pdf.contains("App Test Memo - notes.pdf"));
            Uri pdfUri = newestDownload("App Test Memo - notes%.pdf", name);
            assertNotNull("the PDF summary is in Downloads", pdfUri);
            try (android.os.ParcelFileDescriptor pfd = cr.openFileDescriptor(pdfUri, "r"); android.graphics.pdf.PdfRenderer pr = new android.graphics.pdf.PdfRenderer(pfd)) {
                assertEquals("Android opens the PDF summary", 1, pr.getPageCount());
                // The page is not blank: the title and the marks were drawn on it.
                try (android.graphics.pdf.PdfRenderer.Page pg = pr.openPage(0)) {
                    android.graphics.Bitmap bm = android.graphics.Bitmap.createBitmap(298, 421, android.graphics.Bitmap.Config.ARGB_8888);
                    bm.eraseColor(android.graphics.Color.WHITE);
                    pg.render(bm, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                    int dark = 0, yellow = 0;
                    for (int y = 0; y < 421; y += 2) for (int x = 0; x < 298; x += 2) {
                        int c = bm.getPixel(x, y);
                        int r = android.graphics.Color.red(c), g = android.graphics.Color.green(c), b = android.graphics.Color.blue(c);
                        if (r < 120 && g < 120 && b < 120) dark++;
                        if (r > 200 && g > 180 && b < 160) yellow++;
                    }
                    System.out.println("READALOUD summary page: " + dark + " dark and " + yellow + " yellow points");
                    assertTrue("text on the page: " + dark, dark > 20);
                    assertTrue("highlight colour on the page: " + yellow, yellow > 5);
                }
            }

            String txt = saveSummary("Plain text", "By page");
            System.out.println("READALOUD summary (text): " + txt);
            assertTrue(txt, txt.contains("App Test Memo - notes.txt"));
            Uri txtUri = newestDownload("App Test Memo - notes%.txt", name);
            assertNotNull("the text summary is in Downloads", txtUri);
            String plain = new String(readAll(txtUri), java.nio.charset.StandardCharsets.UTF_8);
            System.out.println("READALOUD summary text: " + plain.replace("\n", " | "));
            assertTrue(plain, plain.startsWith("Notes: App Test Memo\n") && plain.contains("Colours: Yellow = Important") && plain.contains("PAGE 1") && plain.contains("“App Test Memo”\n  Important")
                && plain.contains("“Cash stayed strong.”\n  Note: Ask the board about the buffer\n  Green highlight"));
            // The choice is remembered for next time.
            click(".notes-summary");
            String again = waitFor("the summary dialog again", "[].map.call(document.querySelectorAll('.summary-dialog .chip[aria-pressed=true]'),function(c){return c.textContent}).join(' + ')", 10_000);
            assertEquals("Plain text + By page", again);
            for (Uri u : new Uri[] {docx, pdfUri, txtUri}) cr.delete(u, null, null);
        }
    }

    /** A very small website on the tablet itself, standing in for a news site. */
    private static final class TinySite implements AutoCloseable {
        private final java.net.ServerSocket server;
        private final java.util.Map<String, String> pages = new java.util.concurrent.ConcurrentHashMap<>();
        final java.util.List<String> requests = java.util.Collections.synchronizedList(new java.util.ArrayList<String>());

        TinySite() throws java.io.IOException {
            server = new java.net.ServerSocket(0, 20, java.net.InetAddress.getByName("127.0.0.1"));
            Thread t = new Thread(this::serve, "tiny-site");
            t.setDaemon(true);
            t.start();
        }

        void page(String path, String html) {
            pages.put(path, html);
        }

        String url(String path) {
            return "http://127.0.0.1:" + server.getLocalPort() + path;
        }

        private void serve() {
            while (!server.isClosed()) {
                try (java.net.Socket s = server.accept()) {
                    s.setSoTimeout(10_000);
                    java.io.BufferedReader in = new java.io.BufferedReader(new java.io.InputStreamReader(s.getInputStream(), java.nio.charset.StandardCharsets.ISO_8859_1));
                    String first = in.readLine();
                    if (first == null) continue;
                    String line;
                    while ((line = in.readLine()) != null && !line.isEmpty()) {
                        // the headers are not needed
                    }
                    String[] parts = first.split(" ");
                    String path = parts.length > 1 ? parts[1] : "/";
                    requests.add(parts[0] + " " + path);
                    String html = pages.get(path);
                    byte[] body = (html != null ? html : "<html><body><h1>Not found</h1></body></html>").getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    String head = "HTTP/1.1 " + (html != null ? "200 OK" : "404 Not Found") + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n";
                    java.io.OutputStream out = s.getOutputStream();
                    out.write(head.getBytes(java.nio.charset.StandardCharsets.ISO_8859_1));
                    if (!"HEAD".equals(parts[0])) out.write(body);
                    out.flush();
                } catch (java.io.IOException e) {
                    // the site was closed, or a visitor went away
                }
            }
        }

        @Override
        public void close() throws java.io.IOException {
            server.close();
        }
    }

    /** Hands files to the app as if they had been chosen with "Add" › "Files". Each is {base64, name, type}. */
    private void addFiles(String[]... files) throws Exception {
        StringBuilder js = new StringBuilder("var dt=new DataTransfer();function f(b64,name,type){var b=atob(b64);var u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);dt.items.add(new File([u],name,{type:type}));}");
        for (String[] f : files) js.append("f('").append(f[0]).append("',").append(quote(f[1])).append(",").append(quote(f[2])).append(");");
        js.append("var inp=document.querySelector('input[type=file]');inp.files=dt.files;inp.dispatchEvent(new Event('change'));return 'ok';");
        assertEquals("\"ok\"", eval(js.toString()));
    }

    /** The address under which another app would hand over a file kept in the app's cache (as Android's file sharing does). */
    private static Uri shared(android.content.Context ctx, java.io.File file) {
        return new Uri.Builder().scheme("content").authority(ctx.getPackageName() + ".fileprovider")
            .appendPath("my_cache_images").appendPath(file.getParentFile().getName()).appendPath(file.getName()).build();
    }

    private static java.io.File write(java.io.File dir, String name, byte[] data) throws Exception {
        java.io.File f = new java.io.File(dir, name);
        try (java.io.FileOutputStream out = new java.io.FileOutputStream(f)) {
            out.write(data);
        }
        return f;
    }

    private static final String DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    /** What is open in the reader: its title, then its paragraphs. Null while no document is showing as text. */
    private static final String READING = "(function(){if(!/^#\\/read\\//.test(location.hash))return null;var t=document.querySelector('.doc-title'),x=document.querySelector('.reader-text');"
        + "return t&&x&&x.querySelector('.s')?t.textContent+' :: '+[].map.call(x.querySelectorAll('p'),function(p){return p.textContent.replace(/\\s+/g,' ').trim()}).join(' '):null})()";
    private static final String CARD_KINDS = "[].map.call(document.querySelectorAll('.grid .card'),function(c){var k=c.querySelector('.badge.kind');return c.querySelector('.card-title').textContent+'='+(k?k.textContent:'PDF')}).join(' | ')";
    private static final String TOASTS = "[].map.call(document.querySelectorAll('.toast'),function(t){return t.textContent}).join(' | ')";

    private void toLibrary() throws Exception {
        eval("location.hash='#/';return 1;");
        waitFor("the library", "!/^#\\/read\\//.test(location.hash) && document.querySelector('.add-btn') && document.querySelectorAll('.grid .card').length>0", 30_000);
    }

    private void chooseToAdd(String what) throws Exception {
        click(".add-btn");
        waitFor("the Add menu", "document.querySelector('.add-menu .add-row[data-add=" + what + "]')", 10_000);
        click(".add-menu .add-row[data-add=" + what + "]");
    }

    @Test
    public void i_moreSources_wordEbookTextAndWebArticles_sharingFromOtherApps_andScannedPages() throws Exception {
        android.content.Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String pkg = ctx.getPackageName();
        android.content.pm.PackageManager pm = ctx.getPackageManager();

        // ---- Android offers ReadAloud for the right kinds of file, and only for those ----
        Uri some = Uri.parse("content://com.example.files/document/1");
        int byDefault = android.content.pm.PackageManager.MATCH_DEFAULT_ONLY;
        for (String type : new String[] {"application/pdf", "application/epub+zip", DOCX_MIME, "text/plain", "text/markdown", "text/html"}) {
            assertEquals("“Open with” for " + type, 1, pm.queryIntentActivities(new Intent(Intent.ACTION_VIEW).setDataAndType(some, type).setPackage(pkg), byDefault).size());
            assertEquals("“Share” for " + type, 1, pm.queryIntentActivities(new Intent(Intent.ACTION_SEND).setType(type).setPackage(pkg), byDefault).size());
        }
        for (String type : new String[] {"image/jpeg", "image/png"}) {
            assertEquals("“Share” for " + type, 1, pm.queryIntentActivities(new Intent(Intent.ACTION_SEND).setType(type).setPackage(pkg), byDefault).size());
            assertEquals("“Share” of several " + type, 1, pm.queryIntentActivities(new Intent(Intent.ACTION_SEND_MULTIPLE).setType(type).setPackage(pkg), byDefault).size());
            assertEquals("pictures are not opened with ReadAloud: " + type, 0, pm.queryIntentActivities(new Intent(Intent.ACTION_VIEW).setDataAndType(some, type).setPackage(pkg), byDefault).size());
        }
        assertEquals("“Share” of several PDFs", 1, pm.queryIntentActivities(new Intent(Intent.ACTION_SEND_MULTIPLE).setType("application/pdf").setPackage(pkg), byDefault).size());
        assertEquals("videos are not for ReadAloud", 0, pm.queryIntentActivities(new Intent(Intent.ACTION_VIEW).setDataAndType(some, "video/mp4").setPackage(pkg), byDefault).size());
        assertEquals("nor are spreadsheets", 0, pm.queryIntentActivities(new Intent(Intent.ACTION_SEND).setType("application/vnd.ms-excel").setPackage(pkg), byDefault).size());
        assertEquals("a bare file path is not accepted", 0, pm.queryIntentActivities(new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse("file:///sdcard/x.pdf"), "application/pdf").setPackage(pkg), byDefault).size());
        System.out.println("READALOUD camera app for “Scan pages”: " + pm.resolveActivity(new Intent(MediaStore.ACTION_IMAGE_CAPTURE), 0));
        assertEquals("the app itself asks for no camera permission", android.content.pm.PackageManager.PERMISSION_DENIED, ctx.checkSelfPermission(Manifest.permission.CAMERA));

        java.io.File dir = new java.io.File(ctx.getCacheDir(), "sharetest");
        dir.mkdirs();
        try (TinySite site = new TinySite()) {
            site.page("/news/harbour-plan", "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>A new plan for the harbour | The Quay Gazette</title><meta property=\"og:site_name\" content=\"The Quay Gazette\"></head>"
                + "<body><header><nav><a href=\"/\">Home</a> <a href=\"/sport\">Sport pages</a> <a href=\"/weather\">Weather</a></nav></header><main><article><h1>A new plan for the harbour</h1>"
                + "<p>The council agreed on Monday to rebuild the old east quay. Work will start in spring and should take two years. The café on the pier stays open while the builders are there.</p>"
                + "<h2>What it will cost</h2><p>The first stage is paid for by the port itself. The second stage needs a loan, and the council will vote on that in June. Nobody expects the vote to be close.</p></article></main>"
                + "<aside>Subscribe to our newsletter for daily harbour news.</aside><footer>Copyright The Quay Gazette</footer></body></html>");
            site.page("/news/ferry", "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>The night ferry returns</title></head><body><nav><a href=\"/\">Home</a> <a href=\"/sport\">Sport pages</a></nav>"
                + "<article><h1>The night ferry returns</h1><p>After three winters without it, the night ferry sails again from Friday. It leaves the island at nine and is back before midnight. Tickets cost the same as during the day.</p>"
                + "<p>The harbour master says the new boat is quieter than the old one. People living near the quay had asked for that for years.</p></article><footer>Copyright The Quay Gazette</footer></body></html>");

            try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
                waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
                waitFor("the documents of the earlier tests", "document.querySelectorAll('.grid .card').length>=3", 60_000);
                // Small documents are added one after another here; their audio is prepared gently so the tablet stays quick.
                eval("window.Capacitor.Plugins.ReadAloudPrep.setEffort({effort:'gentle',onlyCharging:false});return 1;");
                Thread.sleep(1500);
                assertNull("the tour is shown only once", nullIfJsonNull(eval("return document.querySelector('dialog.tour-dialog')?1:null")));

                // ---- the tour can be opened again from the "?" button ----
                click("button[aria-label='How ReadAloud works']");
                String step = "(function(){var d=document.querySelector('dialog.tour-dialog[open]');return d&&d.querySelector('h2').textContent+' ['+d.querySelector('.tour-count').textContent+'] '+d.querySelector('.tour-next').textContent})()";
                assertEquals("Welcome to ReadAloud [1 of 5] Next", waitFor("the tour", step, 10_000));
                StringBuilder steps = new StringBuilder();
                for (int n = 0; n < 4; n++) {
                    click(".tour-next");
                    steps.append(decode(eval("return " + step))).append(" / ");
                }
                System.out.println("READALOUD tour: " + steps);
                assertTrue(steps.toString(), steps.toString().contains("Add something to read [2 of 5] Next / Listen [3 of 5] Next / Highlight and take notes [4 of 5] Next / Make it yours, and keep it safe [5 of 5] Start reading"));
                click(".tour-next");
                waitFor("the tour to close", "!document.querySelector('dialog.tour-dialog')", 5_000);

                // ---- "Add" offers four ways; pasted text becomes a document ----
                click(".add-btn");
                String rows = waitFor("the Add menu", "(function(){var r=document.querySelectorAll('.add-menu .add-row');return r.length&&[].map.call(r,function(x){return x.getAttribute('data-add')+'='+x.querySelector('strong').textContent}).join(' | ')})()", 10_000);
                assertEquals("files=Files from this tablet | web=Web article | paste=Paste text | scan=Scan pages", rows);
                click(".add-menu .add-row[data-add=paste]");
                waitFor("the box for the text", "document.querySelector('.paste-dialog .paste-area')", 10_000);
                eval("var a=document.querySelector('.paste-area');a.value='The roof repair was approved. Work starts next week and takes ten days.\\n\\nThe treasurer reported a small surplus for the third year running.'"
                    + ";a.dispatchEvent(new Event('input'));document.querySelector('.paste-title').value='Minutes of Monday';return 1;");
                assertEquals("\"24 words\"", eval("return document.querySelector('.paste-count').textContent"));
                eval("document.querySelector('.paste-dialog').requestSubmit();return 1;");
                String pasted = waitFor("the pasted text to open", READING, 60_000);
                System.out.println("READALOUD pasted: " + pasted);
                assertEquals("Minutes of Monday :: The roof repair was approved. Work starts next week and takes ten days. The treasurer reported a small surplus for the third year running.", pasted);
                assertNull("a document without pages has no page view", nullIfJsonNull(eval("return document.querySelector('.topbar [aria-label^=\"Switch\"]')?1:null")));

                // ---- a Word file and an e-book, chosen together ----
                toLibrary();
                addFiles(new String[] {DOCX_BASE64, "Harbour_report.docx", ""}, new String[] {EPUB_BASE64, "voyage.epub", "application/epub+zip"});
                String both = waitFor("both documents", "(function(){var t=" + TOASTS + ";return /2 documents added/.test(t)&&t})()", 90_000);
                System.out.println("READALOUD added together: " + both);
                String kinds = waitFor("their cards", "(function(){var k=" + CARD_KINDS + ";return /Harbour report=/.test(k)&&/The Short Voyage=/.test(k)&&k})()", 20_000);
                System.out.println("READALOUD library: " + kinds);
                assertTrue(kinds, kinds.contains("Harbour report=Word") && kinds.contains("The Short Voyage=E-book") && kinds.contains("Minutes of Monday=Text") && kinds.contains("App Test Memo=PDF"));
                String book = "[].filter.call(document.querySelectorAll('.grid .card'),function(c){return c.querySelector('.card-title').textContent==='The Short Voyage'})[0]";
                String bookCard = waitFor("the e-book's card", book + "&&" + book + ".querySelector('.card-meta').textContent", 10_000);
                assertTrue("one page per chapter: " + bookCard, bookCard.startsWith("2 pages"));

                // ---- the Word file reads as text with its headings, and is read aloud ----
                eval("[].filter.call(document.querySelectorAll('.grid .card'),function(c){return c.querySelector('.card-title').textContent==='Harbour report'})[0].querySelector('.card-title').click();return 1;");
                String word = waitFor("the Word document", READING, 60_000);
                System.out.println("READALOUD Word: " + word);
                assertEquals("Harbour report :: Harbour Report The harbour was busy all week. Nine ships came in and seven left. Weather Fog on Tuesday slowed the pilots down. The rest of the week was clear.", word);
                assertEquals("\"Harbour Report | Weather\"", eval("return [].map.call(document.querySelectorAll('.reader-text p.hd'),function(p){return p.textContent}).join(' | ')"));
                assertNull("no page view for a Word file", nullIfJsonNull(eval("return document.querySelector('.topbar [aria-label^=\"Switch\"]')?1:null")));
                click(".topbar [aria-label^='Go to']");
                String chapters = waitFor("its chapters", "(function(){var n=document.querySelectorAll('.nav .nav-item');return n.length&&[].map.call(n,function(x){return x.textContent}).join(' | ')})()", 30_000);
                System.out.println("READALOUD Word chapters: " + chapters);
                assertTrue(chapters, chapters.contains("Harbour Report") && chapters.contains("Weather"));
                click(".topbar [aria-label^='Go to']");
                click(".play-btn");
                waitFor("reading aloud to start", "document.querySelector('.play-btn').getAttribute('aria-label')==='Pause'", 30_000);
                waitFor("the reading to move on", "Number(document.querySelector('.seek').value) >= 1", 240_000);
                assertNull("no error banner", nullIfJsonNull(eval("var a=document.querySelector('.player-alert');return a?a.textContent:null;")));
                click(".play-btn");

                // ---- a web article: something that is no address is explained, a real page is fetched without its menus ----
                toLibrary();
                chooseToAdd("web");
                waitFor("the address box", "document.querySelector('.web-dialog .web-url')", 10_000);
                eval("document.querySelector('.web-url').value='not an address';document.querySelector('.web-dialog').requestSubmit();return 1;");
                String wrong = waitFor("the explanation", "(function(){var p=document.querySelector('.web-problem');return p&&!p.hidden&&p.textContent})()", 5_000);
                assertTrue(wrong, wrong.contains("does not look like a web address"));
                eval("document.querySelector('.web-url').value=" + quote(site.url("/news/harbour-plan")) + ";document.querySelector('.web-dialog').requestSubmit();return 1;");
                String article = waitFor("the article to open", READING, 90_000);
                System.out.println("READALOUD article: " + article);
                System.out.println("READALOUD the site was asked: " + site.requests);
                assertTrue(article, article.startsWith("A new plan for the harbour :: A new plan for the harbour The council agreed") && article.contains("The café on the pier stays open")
                    && article.contains("What it will cost") && article.contains("Nobody expects the vote to be close."));
                assertFalse("menus and adverts are left out: " + article, article.contains("Sport pages") || article.contains("Subscribe") || article.contains("Copyright"));
                assertTrue("the page was fetched from the site: " + site.requests, site.requests.contains("GET /news/harbour-plan"));
                assertEquals("\"A new plan for the harbour | What it will cost\"", eval("return [].map.call(document.querySelectorAll('.reader-text p.hd'),function(p){return p.textContent}).join(' | ')"));
                toLibrary();
                String withArticle = decode(eval("return " + CARD_KINDS));
                assertTrue(withArticle, withArticle.contains("A new plan for the harbour=Web article"));

                // ---- a page that does not exist is explained ----
                chooseToAdd("web");
                waitFor("the address box", "document.querySelector('.web-dialog .web-url')", 10_000);
                eval("document.querySelector('.web-url').value=" + quote(site.url("/news/gone")) + ";document.querySelector('.web-dialog').requestSubmit();return 1;");
                String gone = waitFor("the reason", "(function(){var d=document.querySelector('dialog[open] h2');return d&&/could not be added/.test(d.textContent)&&d.parentNode.querySelector('p').textContent})()", 60_000);
                System.out.println("READALOUD missing page: " + gone);
                assertTrue(gone, gone.contains("That page was not found"));
                click("dialog[open] .btn.primary");

                // ---- "Share" from a browser: the page's address arrives, the article is fetched and opened ----
                ctx.startActivity(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "The night ferry returns " + site.url("/news/ferry"))
                    .putExtra(Intent.EXTRA_SUBJECT, "The night ferry returns").setClass(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                String ferry = waitFor("the shared page to open", "(function(){var r=" + READING + ";return r&&/ferry/.test(r)&&r})()", 90_000);
                System.out.println("READALOUD shared page: " + ferry);
                assertTrue(ferry, ferry.startsWith("The night ferry returns :: ") && ferry.contains("People living near the quay had asked for that for years.") && !ferry.contains("Sport pages"));

                // ---- "Share" of a Word file while a document is open: the app goes to the library, adds it and opens it ----
                java.io.File tide = write(dir, "Tide tables.docx", android.util.Base64.decode(DOCX2_BASE64, android.util.Base64.DEFAULT));
                ctx.startActivity(new Intent(Intent.ACTION_SEND).setType(DOCX_MIME).putExtra(Intent.EXTRA_STREAM, shared(ctx, tide))
                    .setClass(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION));
                String tides = waitFor("the shared Word file to open", "(function(){var r=" + READING + ";return r&&/Tide/.test(r)&&r})()", 90_000);
                System.out.println("READALOUD shared file: " + tides);
                assertTrue(tides, tides.startsWith("Tide tables :: Tide Tables High water is at six in the morning."));

                // ---- several files shared at once are all added ----
                java.util.ArrayList<Uri> two = new java.util.ArrayList<>();
                two.add(shared(ctx, write(dir, "Shopping list.txt", "Bread and butter.\n\nTwo litres of milk.".getBytes(java.nio.charset.StandardCharsets.UTF_8))));
                two.add(shared(ctx, write(dir, "Packing list.txt", "Boots and a warm coat.\n\nThe blue umbrella.".getBytes(java.nio.charset.StandardCharsets.UTF_8))));
                ctx.startActivity(new Intent(Intent.ACTION_SEND_MULTIPLE).setType("text/plain").putParcelableArrayListExtra(Intent.EXTRA_STREAM, two)
                    .setClass(ctx, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION));
                String lists = waitFor("both shared files", "(function(){if(/^#\\/read\\//.test(location.hash))return null;var k=" + CARD_KINDS + ";return /Shopping list=Text/.test(k)&&/Packing list=Text/.test(k)&&k})()", 90_000);
                System.out.println("READALOUD after sharing: " + lists);
                assertTrue(lists, lists.contains("Tide tables=Word") && lists.contains("The night ferry returns=Web article"));
                // The copies made for handing over are removed again.
                java.io.File incoming = new java.io.File(ctx.getCacheDir(), "incoming");
                long until = System.currentTimeMillis() + 15_000;
                while (incoming.list() != null && incoming.list().length > 0 && System.currentTimeMillis() < until) Thread.sleep(300);
                assertEquals("no copies are left behind", 0, incoming.list() == null ? 0 : incoming.list().length);
            }

            // ---- "Open with ReadAloud" while the app is not running: it starts and opens the file ----
            java.io.File letter = write(dir, "Letter from the board.md", "# Letter from the board\n\nDear members, the **spring meeting** is on the first Friday of May.\n\n- Bring your badge\n- Doors open at six\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
            Intent open = new Intent(Intent.ACTION_VIEW).setDataAndType(shared(ctx, letter), "text/markdown").setClass(ctx, MainActivity.class).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(open)) {
                String opened = waitFor("the file to open in the newly started app", "(function(){var r=" + READING + ";return r&&/Letter/.test(r)&&r})()", 120_000);
                System.out.println("READALOUD opened with: " + opened);
                assertTrue(opened, opened.startsWith("Letter from the board :: Letter from the board Dear members, the spring meeting is on the first Friday of May. • Bring your badge • Doors open at six"));

                // ---- "Scan pages": a picture of a page becomes a document whose text is recognised ----
                toLibrary();
                eval("window.Capacitor.Plugins.ReadAloudPrep.setEffort({effort:'gentle',onlyCharging:false});return 1;");
                chooseToAdd("scan");
                String scan = waitFor("the scan dialog", "(function(){var d=document.querySelector('.scan-dialog');return d&&[].map.call(d.querySelectorAll('.scan-buttons .btn'),function(b){return b.textContent}).join(' | ')})()", 10_000);
                assertEquals("Take a photo | Choose pictures", scan);
                assertEquals("the camera button asks the tablet's camera app for a photo", "\"image/* environment\"", eval("var c=document.querySelector('.scan-camera');return c.accept+' '+c.getAttribute('capture')"));
                // (the emulator has no camera: a page is drawn and handed over as if chosen from the gallery)
                eval("var c=document.createElement('canvas');c.width=1500;c.height=1000;var x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,1500,1000);x.fillStyle='#111';x.font='52px sans-serif';"
                    + "['The night ferry leaves at nine.','Tickets are sold at the green kiosk.','Children travel free on Sundays.'].forEach(function(l,i){x.fillText(l,110,200+i*130)});"
                    + "c.toBlob(function(b){var dt=new DataTransfer();dt.items.add(new File([b],'page.jpg',{type:'image/jpeg'}));var inp=document.querySelector('.scan-gallery');inp.files=dt.files;inp.dispatchEvent(new Event('change'));},'image/jpeg',0.92);return 1;");
                waitFor("the page in the list", "document.querySelectorAll('.scan-dialog .scan-page img').length===1", 20_000);
                eval("document.querySelector('.scan-title').value='Ferry notice';return 1;");
                click(".scan-dialog .dialog-actions .btn.primary");
                waitFor("the text of the picture to be read", "/^#\\/read\\//.test(location.hash) && document.querySelector('.doc-title') && document.querySelector('.doc-title').textContent==='Ferry notice' && document.querySelector('.reader-text .s, .pv-page')", 420_000);
                // (a scan is a PDF: it may open showing its pages; the recognised text is on the text view)
                eval("if(!document.querySelector('.reader-text')){var b=document.querySelector('.topbar [aria-label=\"Switch to text view\"]');if(b)b.click();}return 1;");
                String ocr = waitFor("the recognised text", "(function(){var r=" + READING + ";return r&&/Ferry notice ::/.test(r)&&r})()", 30_000);
                System.out.println("READALOUD scanned: " + ocr);
                String low = ocr.toLowerCase(java.util.Locale.ROOT);
                assertTrue(ocr, low.contains("ferry leaves at nine") && low.contains("green kiosk") && low.contains("sundays"));
                assertNotNull("a scan keeps its pages: it has a page view", nullIfJsonNull(eval("return document.querySelector('.topbar [aria-label^=\"Switch\"]')?1:null")));
                toLibrary();
                String scanned = "[].filter.call(document.querySelectorAll('.grid .card'),function(c){return c.querySelector('.card-title').textContent==='Ferry notice'})[0]";
                String scanCard = waitFor("the scan's card", scanned + "&&" + scanned + ".querySelector('.card-meta').textContent", 10_000);
                assertTrue(scanCard, scanCard.startsWith("1 page") && scanCard.contains("OCR"));
                eval("window.Capacitor.Plugins.ReadAloudPrep.setEffort({effort:'balanced',onlyCharging:false});return 1;");
            }
        } finally {
            java.io.File[] left = dir.listFiles();
            if (left != null) for (java.io.File f : left) f.delete();
            dir.delete();
        }
    }

    /** Makes `sentences` sentences on `engines` engines at the same time; returns sentences per minute. */
    private static double throughput(java.util.List<io.github.jens0606.readaloud.prep.KokoroEngine> engines, String voice, int threads, boolean spin, int sentences) throws Exception {
        java.util.Random rnd = new java.util.Random(7);
        long[][] ids = new long[sentences][];
        for (int k = 0; k < sentences; k++) {
            ids[k] = new long[70];
            for (int t = 1; t < 69; t++) ids[k][t] = 16 + rnd.nextInt(100);
        }
        for (io.github.jens0606.readaloud.prep.KokoroEngine e : engines) {
            e.load(threads, spin);
            e.synth(ids[0], voice); // warm up
        }
        java.util.concurrent.atomic.AtomicInteger next = new java.util.concurrent.atomic.AtomicInteger();
        java.util.concurrent.atomic.AtomicInteger samples = new java.util.concurrent.atomic.AtomicInteger();
        Exception[] failure = new Exception[1];
        long t0 = System.nanoTime();
        java.util.List<Thread> ts = new java.util.ArrayList<>();
        for (io.github.jens0606.readaloud.prep.KokoroEngine e : engines) {
            Thread t = new Thread(() -> {
                try {
                    int k;
                    while ((k = next.getAndIncrement()) < sentences) samples.addAndGet(e.synth(ids[k], voice).pcm.length);
                } catch (Exception ex) {
                    failure[0] = ex;
                }
            });
            ts.add(t);
            t.start();
        }
        for (Thread t : ts) t.join();
        double seconds = (System.nanoTime() - t0) / 1e9;
        for (io.github.jens0606.readaloud.prep.KokoroEngine e : engines) e.close();
        if (failure[0] != null) throw failure[0];
        assertTrue("the voice made sound", samples.get() > 24000);
        double speech = samples.get() / 24000.0;
        System.out.println("READALOUD bench detail: " + sentences + " sentences, " + String.format("%.1f", seconds) + " s of work for " + String.format("%.1f", speech) + " s of speech");
        return sentences * 60.0 / seconds;
    }

    @Test
    public void j_speedOfMakingAudio_oneEngineOrTwo_waitingOrSleeping() throws Exception {
        android.content.Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
        // Nothing else may use the processor while this measures.
        Prep prep = Prep.get(ctx);
        prep.core.shutdown();
        java.io.File dir = new java.io.File(ctx.getFilesDir(), "kokoro");
        java.io.File model = new java.io.File(dir, "model.onnx");
        java.io.File voices = new java.io.File(dir, "voices");
        assertTrue("the voice model is on the tablet", model.isFile() && model.length() > 50_000_000L);
        String[] names = voices.list();
        assertTrue("a voice is on the tablet", names != null && names.length > 0);
        String voice = names[0].replace(".bin", "");
        int cores = Math.max(1, Runtime.getRuntime().availableProcessors());
        int half = Math.max(1, (cores - 1) / 2);
        System.out.println("READALOUD bench: " + cores + " cores, voice " + voice);
        java.util.function.IntFunction<java.util.List<io.github.jens0606.readaloud.prep.KokoroEngine>> engines = n -> {
            java.util.List<io.github.jens0606.readaloud.prep.KokoroEngine> l = new java.util.ArrayList<>();
            for (int k = 0; k < n; k++) l.add(new io.github.jens0606.readaloud.prep.KokoroEngine(model, voices));
            return l;
        };
        int n = 8;
        double balanced = throughput(engines.apply(1), voice, Math.max(2, cores / 2), false, n);
        System.out.println("READALOUD bench: balanced (one engine, " + Math.max(2, cores / 2) + " threads, sleeping): " + String.format("%.1f", balanced) + " sentences a minute");
        double oldFast = throughput(engines.apply(1), voice, Math.max(1, cores - 1), false, n);
        System.out.println("READALOUD bench: old fast (one engine, " + Math.max(1, cores - 1) + " threads, sleeping): " + String.format("%.1f", oldFast) + " sentences a minute");
        double spinning = throughput(engines.apply(1), voice, Math.max(1, cores - 1), true, n);
        System.out.println("READALOUD bench: one engine, " + Math.max(1, cores - 1) + " threads, waiting actively: " + String.format("%.1f", spinning) + " sentences a minute");
        double two = throughput(engines.apply(2), voice, half, true, n);
        System.out.println("READALOUD bench: new fast (two engines, " + half + " threads each, waiting actively): " + String.format("%.1f", two) + " sentences a minute");
        double twoSleeping = throughput(engines.apply(2), voice, half, false, n);
        System.out.println("READALOUD bench: two engines, " + half + " threads each, sleeping: " + String.format("%.1f", twoSleeping) + " sentences a minute");
        double single = throughput(engines.apply(1), voice, 1, false, 4);
        System.out.println("READALOUD bench: one engine, one thread: " + String.format("%.1f", single) + " sentences a minute");
        double four = throughput(engines.apply(Math.min(4, cores)), voice, 1, false, n);
        System.out.println("READALOUD bench: " + Math.min(4, cores) + " engines, one thread each: " + String.format("%.1f", four) + " sentences a minute");
        // The other tests after this one need the normal engine running again.
        prep.core.start();
    }

    private static final String MUSIC_EL = "document.querySelector('audio[data-ambient]')";

    @Test
    public void k_backgroundSound_alphaWavesAndClassical_playOnWithTheScreenOff() throws Exception {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            waitFor("the library screen", "document.querySelector('.topbar .brand')", 60_000);
            eval("var d=document.querySelector('dialog.tour-dialog');if(d)d.close();return 1");
            click("button[aria-label='Sound: alpha waves and music']");
            waitFor("the sound sheet", "document.querySelector('dialog.sheet .sound-play')", 10_000);
            // alpha waves are on by default; start them
            click(".sound-play");
            waitFor("the alpha waves to play", "(function(){var a=" + MUSIC_EL + ";return a&&!a.paused&&a.currentTime>1})()", 30_000);
            assertEquals("\"true\"", eval("return document.querySelector('.sound-play').getAttribute('aria-pressed')"));
            // classical music on top, for all pieces
            eval("var rows=[].slice.call(document.querySelectorAll('dialog.sheet label.toggle-row'));var r=rows.filter(function(x){return x.textContent.indexOf('Classical')>=0})[0];r.querySelector('input').click();return 1");
            waitFor("the classical music to be ready", "document.querySelector('.sound-state') && document.querySelector('.sound-state').textContent.indexOf('Getting')<0 && document.querySelector('.sound-state').textContent.indexOf('Playing')==0", 60_000);
            // the voice slider and the two music sliders are separate controls
            assertEquals("3", eval("return document.querySelectorAll('dialog.sheet input[type=range]').length"));
            double t1 = num(MUSIC_EL + ".currentTime");
            Thread.sleep(3000);
            double t2 = num(MUSIC_EL + ".currentTime");
            System.out.println("READALOUD sound: playing " + t1 + " -> " + t2);
            assertTrue("the sound keeps playing", t2 > t1 + 2);

            // the screen goes off: the sound carries on
            pinned = current();
            try {
                double before = num(MUSIC_EL + ".currentTime");
                shell("input keyevent 223");
                Thread.sleep(8000);
                android.os.PowerManager pm = (android.os.PowerManager) pinned.getSystemService(android.content.Context.POWER_SERVICE);
                boolean off = !pm.isInteractive();
                double during = num(MUSIC_EL + ".currentTime");
                System.out.println("READALOUD sound with the screen off: " + off + "; " + before + " -> " + during + "; paused " + eval("return " + MUSIC_EL + ".paused"));
                assertTrue("the screen was off", off);
                assertTrue("the sound carried on with the screen off", during > before + 5);
            } finally {
                shell("input keyevent 224");
                shell("wm dismiss-keyguard");
                shell("input keyevent 82");
                pinned = null;
            }
            // pause it
            long end = System.currentTimeMillis() + 30_000;
            while (current() == null && System.currentTimeMillis() < end) Thread.sleep(300);
            click(".sound-play");
            waitFor("the sound to stop", "!" + MUSIC_EL, 10_000);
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

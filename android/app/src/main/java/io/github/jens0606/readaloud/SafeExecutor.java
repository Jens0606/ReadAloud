package io.github.jens0606.readaloud;

import android.util.Log;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** A background thread whose tasks can never crash the app with an unexpected error. */
final class SafeExecutor {

    private SafeExecutor() {}

    static ExecutorService single() {
        return new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS, new LinkedBlockingQueue<>()) {
            @Override
            public void execute(Runnable task) {
                super.execute(() -> {
                    try {
                        task.run();
                    } catch (Throwable t) {
                        Log.e("ReadAloud", "Background task failed", t);
                    }
                });
            }
        };
    }
}

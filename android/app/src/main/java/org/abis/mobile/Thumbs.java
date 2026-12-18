package org.abis.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Looper;
import android.util.LruCache;
import android.widget.ImageView;

import java.io.File;
import java.io.FileOutputStream;
import java.util.Arrays;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Real animal photos from the ABIS server, shown in lists and cards.
 * Each photo is downloaded once, shrunk, kept in memory and in the app's cache folder,
 * so it still shows when the phone is offline. Android may clear the cache folder when storage is low.
 */
final class Thumbs {
    private static final int SIDE = 480;          // longest side of a cached photo, px
    private static final int MAX_FILES = 400;     // cache folder limit (about 20-40 MB)
    private static final ExecutorService IO = Executors.newFixedThreadPool(2);
    private static final Handler UI = new Handler(Looper.getMainLooper());
    private static final LruCache<Long, Bitmap> MEM = new LruCache<Long, Bitmap>(12 * 1024 * 1024) {
        @Override
        protected int sizeOf(Long key, Bitmap b) { return b.getByteCount(); }
    };

    private Thumbs() { }

    /** Shows photo imageId in iv. The view keeps its background as a placeholder until the photo arrives. */
    static void load(Context ctx, final long imageId, final ImageView iv) {
        iv.setTag(imageId);
        Bitmap hit = MEM.get(imageId);
        if (hit != null) {
            iv.setImageBitmap(hit);
            return;
        }
        iv.setImageDrawable(null);
        if (imageId <= 0) return;
        final Context app = ctx.getApplicationContext();
        IO.execute(() -> {
            File f = new File(dir(app), imageId + ".jpg");
            Bitmap b = f.exists() ? BitmapFactory.decodeFile(f.getPath()) : null;
            if (b == null) {
                try {
                    b = Photos.decode(Session.api(app).image(imageId), SIDE);
                    if (b != null) {
                        try (FileOutputStream out = new FileOutputStream(f)) {
                            b.compress(Bitmap.CompressFormat.JPEG, 85, out);
                        }
                        prune(f.getParentFile());
                    }
                } catch (Exception e) {
                    return;   // offline or photo removed: the placeholder stays
                }
            }
            if (b == null) return;
            MEM.put(imageId, b);
            final Bitmap shown = b;
            UI.post(() -> {
                if (Long.valueOf(imageId).equals(iv.getTag())) iv.setImageBitmap(shown);
            });
        });
    }

    private static File dir(Context c) {
        File d = new File(c.getCacheDir(), "thumbs");
        if (!d.isDirectory()) d.mkdirs();
        return d;
    }

    /** Keeps the newest MAX_FILES photos. */
    private static synchronized void prune(File d) {
        File[] all = d.listFiles();
        if (all == null || all.length <= MAX_FILES) return;
        Arrays.sort(all, (x, y) -> Long.compare(y.lastModified(), x.lastModified()));
        for (int i = MAX_FILES; i < all.length; i++) all[i].delete();
    }
}

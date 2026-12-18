package org.abis.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.UUID;

/** Photo preparation: upright, at most 1600 px on the long side, JPEG 90. */
public final class Photos {
    public static final int MAX_SIDE = 1600;   // keeps muzzle/coat detail, ~300-600 KB per photo

    private Photos() { }

    public static File outboxDir(Context c) {
        File d = new File(c.getFilesDir(), "outbox");
        //noinspection ResultOfMethodCallIgnored
        d.mkdirs();
        return d;
    }

    public static File newCaptureFile(Context c) {
        return new File(PhotoProvider.dir(c), "cap_" + UUID.randomUUID().toString().replace("-", "") + ".jpg");
    }

    public static void copy(InputStream in, File dst) throws IOException {
        try (InputStream i = in; OutputStream o = new FileOutputStream(dst)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = i.read(buf)) > 0) o.write(buf, 0, n);
        }
    }

    /** Converts a raw camera/gallery file into an upload-ready JPEG in the outbox folder. Deletes the raw file. */
    public static File prepare(Context c, File raw) throws IOException {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(raw.getAbsolutePath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            //noinspection ResultOfMethodCallIgnored
            raw.delete();
            throw new IOException("Not an image, or the camera did not save a photo.");
        }
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = sample;
        Bitmap bmp = BitmapFactory.decodeFile(raw.getAbsolutePath(), o);
        if (bmp == null) throw new IOException("Could not read the photo.");

        Matrix m = new Matrix();
        int rot = rotation(raw);
        if (rot != 0) m.postRotate(rot);
        float scale = Math.min(1f, MAX_SIDE / (float) Math.max(bmp.getWidth(), bmp.getHeight()));
        if (scale < 1f) m.postScale(scale, scale);
        if (!m.isIdentity()) {
            Bitmap t = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
            if (t != bmp) bmp.recycle();
            bmp = t;
        }
        File out = new File(outboxDir(c), UUID.randomUUID().toString() + ".jpg");
        try (OutputStream os = new FileOutputStream(out)) {
            bmp.compress(Bitmap.CompressFormat.JPEG, 90, os);
        } finally {
            bmp.recycle();
            //noinspection ResultOfMethodCallIgnored
            raw.delete();
        }
        return out;
    }

    private static int rotation(File f) {
        try {
            int o = new ExifInterface(f.getAbsolutePath()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            switch (o) {
                case ExifInterface.ORIENTATION_ROTATE_90: return 90;
                case ExifInterface.ORIENTATION_ROTATE_180: return 180;
                case ExifInterface.ORIENTATION_ROTATE_270: return 270;
                default: return 0;
            }
        } catch (IOException e) {
            return 0;
        }
    }

    /** Small bitmap for on-screen thumbnails. */
    public static Bitmap thumbnail(String path, int maxSide) {
        BitmapFactory.Options b = new BitmapFactory.Options();
        b.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(path, b);
        int s = 1;
        while (Math.max(b.outWidth, b.outHeight) / (s * 2) >= maxSide) s *= 2;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = s;
        return BitmapFactory.decodeFile(path, o);
    }

    public static Bitmap decode(byte[] data, int maxSide) {
        BitmapFactory.Options b = new BitmapFactory.Options();
        b.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(data, 0, data.length, b);
        int s = 1;
        while (Math.max(b.outWidth, b.outHeight) / (s * 2) >= maxSide) s *= 2;
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inSampleSize = s;
        return BitmapFactory.decodeByteArray(data, 0, data.length, o);
    }
}

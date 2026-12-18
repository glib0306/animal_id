package org.abis.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.View;
import android.widget.ArrayAdapter;
import android.widget.Spinner;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Shared helpers: background work, sign-in check, photo capture and gallery pick. */
public abstract class BaseActivity extends Activity {
    static final ExecutorService BG = Executors.newFixedThreadPool(2);
    private static final int REQ_CAMERA = 9001;
    private static final int REQ_GALLERY = 9002;
    static final String[] BIOMETRIC_TYPES = {"body", "face", "muzzle", "nose", "coat", "ear"};

    private File pendingCapture;
    private boolean destroyed;

    public interface Work<T> { T run() throws Exception; }

    public interface Done<T> { void done(T value); }

    /** Runs work off the UI thread; delivers the result (or shows the error) on the UI thread. */
    protected <T> void bg(final Work<T> work, final Done<T> done) {
        BG.execute(() -> {
            T value = null;
            Exception error = null;
            try {
                value = work.run();
            } catch (Exception e) {
                error = e;
            }
            final T v = value;
            final Exception err = error;
            runOnUiThread(() -> {
                if (destroyed) return;
                if (err != null) {
                    if (err instanceof ApiException && ((ApiException) err).isAuth()) {
                        toast("Session expired. Sign in again.");
                        Session.clear(this);
                        startActivity(new Intent(this, LoginActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NEW_TASK));
                        finish();
                        return;
                    }
                    onError(err);
                } else if (done != null) {
                    done.done(v);
                }
            });
        });
    }

    protected void onError(Exception e) {
        toast(e.getMessage() == null ? e.toString() : e.getMessage());
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (saved != null && saved.getString("pendingCapture") != null) pendingCapture = new File(saved.getString("pendingCapture"));
        if (requiresLogin() && Session.token(this) == null) {
            startActivity(new Intent(this, LoginActivity.class));
            finish();
        }
    }

    protected boolean requiresLogin() { return true; }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (pendingCapture != null) out.putString("pendingCapture", pendingCapture.getAbsolutePath());
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        super.onDestroy();
    }

    protected void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    protected void alert(String title, String message) {
        new AlertDialog.Builder(this).setTitle(title).setMessage(message).setPositiveButton(android.R.string.ok, null).show();
    }

    @SuppressWarnings("unchecked")
    protected <V extends View> V v(int id) { return (V) findViewById(id); }

    /** Wires the bottom navigation bar (layout/nav_bar) if the screen has one, and rounds the banner photo. */
    protected void setupNav(final int current) {
        View banner = findViewById(R.id.banner);
        if (banner != null) banner.setClipToOutline(true);
        // Screens with the bottom bar use the farm banner instead of the title bar (as in the mockups).
        View bar = findViewById(R.id.nav_bar);
        if (bar != null && bar.getVisibility() == View.VISIBLE && getActionBar() != null) getActionBar().hide();
        final int[] ids = {R.id.nav_home, R.id.nav_animals, R.id.nav_identify, R.id.nav_reports, R.id.nav_settings};
        final Class<?>[] to = {MainActivity.class, AnimalsActivity.class, IdentifyActivity.class, ReportsActivity.class, SettingsActivity.class};
        for (int i = 0; i < ids.length; i++) {
            View item = findViewById(ids[i]);
            if (item == null) return;
            final int id = ids[i];
            final Class<?> target = to[i];
            item.setSelected(id == current);
            if (id == R.id.nav_identify) item.setEnabled(Session.can(this, "identify.run"));
            item.setOnClickListener(x -> {
                if (id == current) return;
                startActivity(new Intent(this, target).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT));
                overridePendingTransition(0, 0);
            });
        }
    }

    /**
     * Puts the mockups' header (round back button, title, subtitle) above the screen's content
     * and hides the system title bar. Returns the header's action button (hidden until given text).
     */
    protected android.widget.Button header(String title, String subtitle) {
        if (getActionBar() != null) getActionBar().hide();
        android.view.ViewGroup content = findViewById(android.R.id.content);
        View root = content.getChildAt(0);
        View head = getLayoutInflater().inflate(R.layout.page_header, content, false);
        if (root != null) {
            content.removeView(root);
            android.widget.LinearLayout wrap = new android.widget.LinearLayout(this);
            wrap.setOrientation(android.widget.LinearLayout.VERTICAL);
            wrap.addView(head);
            wrap.addView(root, new android.widget.LinearLayout.LayoutParams(-1, 0, 1f));
            content.addView(wrap, new android.view.ViewGroup.LayoutParams(-1, -1));
        }
        ((android.widget.TextView) head.findViewById(R.id.header_title)).setText(title);
        android.widget.TextView sub = head.findViewById(R.id.header_sub);
        sub.setText(subtitle);
        sub.setVisibility(subtitle == null ? View.GONE : View.VISIBLE);
        head.findViewById(R.id.header_back).setOnClickListener(x -> onBackPressed());
        return head.findViewById(R.id.header_action);
    }

    protected void setHeaderSubtitle(String subtitle) {
        android.widget.TextView sub = findViewById(R.id.header_sub);
        if (sub == null) return;
        sub.setText(subtitle);
        sub.setVisibility(subtitle == null ? View.GONE : View.VISIBLE);
    }

    /** Ask, then sign out. Items waiting to sync stay on the phone. */
    protected void confirmLogout() {
        int n = LocalDb.get(this).pendingCount();
        new AlertDialog.Builder(this).setTitle("Sign out?")
                .setMessage(n > 0 ? n + " item(s) are still waiting to sync. They stay on this phone and are sent after the next sign-in." : null)
                .setPositiveButton("Sign out", (d, w) -> {
                    final ApiClient api = Session.api(this);
                    BG.execute(api::logout);
                    Session.clear(this);
                    startActivity(new Intent(this, LoginActivity.class)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK));
                    finish();
                })
                .setNegativeButton(android.R.string.cancel, null).show();
    }

    // ---------- photos ----------

    /** Ask: camera or gallery. The prepared file arrives in onPhotoReady. */
    protected void choosePhoto() {
        new AlertDialog.Builder(this).setItems(new String[]{getString(R.string.take_photo), getString(R.string.pick_photo)},
                (d, which) -> {
                    if (which == 0) takePhoto(); else pickPhoto();
                }).show();
    }

    protected void takePhoto() {
        pendingCapture = Photos.newCaptureFile(this);
        Uri uri = PhotoProvider.uriFor(pendingCapture);
        Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        i.putExtra(MediaStore.EXTRA_OUTPUT, uri);
        i.setClipData(ClipData.newRawUri("photo", uri));
        i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(i, REQ_CAMERA);
        } catch (android.content.ActivityNotFoundException e) {
            toast("No camera app found. Use the gallery instead.");
        }
    }

    protected void pickPhoto() {
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).setType("image/*").addCategory(Intent.CATEGORY_OPENABLE);
        try {
            startActivityForResult(Intent.createChooser(i, getString(R.string.pick_photo)), REQ_GALLERY);
        } catch (android.content.ActivityNotFoundException e) {
            toast("No gallery app found.");
        }
    }

    /** Imports an image from a content URI (gallery pick or a share from another app). */
    protected void importPhoto(final Uri uri) {
        final File raw = Photos.newCaptureFile(this);
        bg(() -> {
            Photos.copy(getContentResolver().openInputStream(uri), raw);
            return Photos.prepare(this, raw);
        }, this::onPhotoReady);
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_CAMERA) {
            final File raw = pendingCapture;
            pendingCapture = null;
            if (result != RESULT_OK || raw == null) {
                if (raw != null) //noinspection ResultOfMethodCallIgnored
                    raw.delete();
                return;
            }
            bg(() -> Photos.prepare(this, raw), this::onPhotoReady);
        } else if (req == REQ_GALLERY && result == RESULT_OK && data != null && data.getData() != null) {
            importPhoto(data.getData());
        }
    }

    protected void onPhotoReady(File photo) { }

    // ---------- small utilities ----------

    protected Spinner speciesSpinner(int id, boolean allowAny, String select) {
        List<String[]> sp = LocalDb.get(this).species();
        String[] labels = new String[sp.size() + (allowAny ? 1 : 0)];
        final String[] codes = new String[labels.length];
        int k = 0;
        if (allowAny) { labels[0] = "(automatic / any)"; codes[0] = ""; k = 1; }
        for (String[] s : sp) { labels[k] = s[1]; codes[k] = s[0]; k++; }
        Spinner s = v(id);
        ArrayAdapter<String> a = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, labels);
        a.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        s.setAdapter(a);
        s.setTag(codes);
        for (int i = 0; i < codes.length; i++) if (codes[i].equals(select)) s.setSelection(i);
        return s;
    }

    protected static String selectedCode(Spinner s) {
        return ((String[]) s.getTag())[s.getSelectedItemPosition()];
    }

    protected Spinner simpleSpinner(int id, String[] values, String select) {
        Spinner s = v(id);
        ArrayAdapter<String> a = new ArrayAdapter<>(this, android.R.layout.simple_spinner_item, values);
        a.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        s.setAdapter(a);
        s.setTag(values);
        for (int i = 0; i < values.length; i++) if (values[i].equals(select)) s.setSelection(i);
        return s;
    }

    static String newRef() { return UUID.randomUUID().toString(); }

    static String nowUtcIso() {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date());
    }

    /** Sync in the background, then call back with the result summary. */
    protected void syncNow(final Done<SyncEngine.Result> done) {
        bg(() -> {
            SyncEngine.Result r = new SyncEngine(Session.api(this), LocalDb.get(this)).runOnce();
            if (!r.authRequired && r.stoppedBecause == null) refreshCaches();
            return r;
        }, r -> {
            if (r.authRequired) {
                toast("Session expired. Sign in again.");
                Session.clear(this);
                startActivity(new Intent(this, LoginActivity.class));
                finish();
                return;
            }
            if (done != null) done.done(r);
        });
    }

    /** Pull species and the animal list so search works offline. */
    void refreshCaches() throws Exception {
        ApiClient api = Session.api(this);
        LocalDb db = LocalDb.get(this);
        db.replaceSpecies(api.species());
        db.replaceAnimals(api.animals("", 1000).getJSONArray("rows"));
        if (Session.can(this, "animals.read")) {
            JSONObject d = api.dashboard();
            ApiClient.put(d, "fetched_at", new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date()));
            d.remove("recognition_metrics");   // not shown on the phone
            db.setMeta("dashboard", d.toString());
        }
        db.setMeta("last_sync", new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault()).format(new Date()));
        db.pruneDone(7L * 24 * 3600 * 1000);
    }
}

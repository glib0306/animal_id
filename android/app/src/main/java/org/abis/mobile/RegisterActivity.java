package org.abis.mobile;

import android.app.AlertDialog;
import android.os.Bundle;
import android.view.View;
import android.widget.AdapterView;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Register a new animal with enrollment photos (SRS 4.1, 4.2), or add enrollment photos to an existing
 * animal (extras "animal_id" + "abis_id"). Everything is queued first, so it also works offline.
 */
public class RegisterActivity extends BaseActivity {
    private static final String[] SEX = {"unknown", "female", "male"};
    private static final String[] VIEWS = {"front", "left", "right", "region", "other"};

    private long animalId;          // existing animal (enroll mode), 0 for a new registration
    private String abisId;
    private Spinner species, btype, view;
    private final List<String[]> photos = new ArrayList<>();   // {path, btype, view}

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_register);
        animalId = getIntent().getLongExtra("animal_id", 0);
        abisId = getIntent().getStringExtra("abis_id");
        String spCode = getIntent().getStringExtra("species");

        species = speciesSpinner(R.id.species, false, spCode == null ? "cattle" : spCode);
        simpleSpinner(R.id.sex, SEX, "unknown");
        btype = simpleSpinner(R.id.btype, BIOMETRIC_TYPES, "body");
        view = simpleSpinner(R.id.view, VIEWS, "front");

        header(animalId > 0 ? "Biometric Enrollment" : "Register Animal",
                animalId > 0 ? "Add photos so ABIS can identify " + abisId : "Register a new animal with its photos");
        if (animalId > 0) {
            ((TextView) v(R.id.title)).setText("Add photos for " + abisId);
            v(R.id.form).setVisibility(View.GONE);
        } else {
            ((TextView) v(R.id.title)).setText("New animal");
        }
        species.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override public void onItemSelected(AdapterView<?> p, View vw, int pos, long id) { updateHint(); }
            @Override public void onNothingSelected(AdapterView<?> p) { }
        });
        updateHint();

        if (saved != null && saved.getString("photos") != null) {
            try {
                JSONArray arr = new JSONArray(saved.getString("photos"));
                for (int i = 0; i < arr.length(); i++) {
                    JSONArray p = arr.getJSONArray(i);
                    addPhotoView(new String[]{p.getString(0), p.getString(1), p.getString(2)});
                }
            } catch (Exception ignored) { }
        }
        v(R.id.add_photo).setOnClickListener(x -> choosePhoto());
        v(R.id.add_tile).setOnClickListener(x -> choosePhoto());
        v(R.id.save).setOnClickListener(x -> save());
        ((android.widget.Button) v(R.id.save)).setText(animalId > 0 ? "✓  Enroll photos" : "✓  Register animal");
        refreshProgress();
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        JSONArray arr = new JSONArray();
        for (String[] p : photos) arr.put(new JSONArray(java.util.Arrays.asList(p)));
        out.putString("photos", arr.toString());
    }

    private void updateHint() {
        String code = selectedCode(species);
        String primary = "body", secondary = null;
        for (String[] s : LocalDb.get(this).species()) {
            if (s[0].equals(code)) { primary = s[2]; secondary = s[3]; }
        }
        ((TextView) v(R.id.photo_hint)).setText("Take at least 3 sharp photos: front, left and right. Recommended for this species: "
                + primary + (secondary != null && !secondary.isEmpty() && !"null".equals(secondary) ? " and " + secondary : "")
                + ". For muzzle, nose, face, ear or coat, fill the frame with that part. Only one animal per photo.");
    }

    @Override
    protected void onPhotoReady(File photo) {
        addPhotoView(new String[]{photo.getAbsolutePath(), selectedCode(btype), selectedCode(view)});
        // Move the view selector on (front -> left -> right) to speed up the usual 3-photo set.
        int pos = view.getSelectedItemPosition();
        if (pos < 2) view.setSelection(pos + 1);
    }

    private void addPhotoView(final String[] p) {
        photos.add(p);
        final LinearLayout strip = v(R.id.photos);
        float dp = getResources().getDisplayMetrics().density;
        final LinearLayout cell = new LinearLayout(this);
        cell.setOrientation(LinearLayout.VERTICAL);
        cell.setPadding(0, 0, (int) (8 * dp), 0);
        ImageView iv = new ImageView(this);
        iv.setLayoutParams(new LinearLayout.LayoutParams((int) (110 * dp), (int) (82 * dp)));
        iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
        iv.setImageBitmap(Photos.thumbnail(p[0], 300));
        TextView label = IdentifyActivity.text(this, p[1] + " · " + p[2] + "  ✕", Ui.MUTED, 12);
        cell.addView(iv);
        cell.addView(label);
        cell.setOnClickListener(x -> new AlertDialog.Builder(this).setMessage("Remove this photo?")
                .setPositiveButton("Remove", (d, w) -> {
                    photos.remove(p);
                    strip.removeView(cell);
                    refreshProgress();
                    //noinspection ResultOfMethodCallIgnored
                    new File(p[0]).delete();
                }).setNegativeButton(android.R.string.cancel, null).show());
        strip.addView(cell);
        refreshProgress();
    }

    /** Step bar and photo checklist, from what has really been entered and photographed so far. */
    private void refreshProgress() {
        float dp = getResources().getDisplayMetrics().density;
        java.util.Set<String> views = new java.util.HashSet<>();
        for (String[] p : photos) views.add(p[2]);
        boolean infoDone = true;   // species is always chosen; the other fields are optional
        boolean photosDone = photos.size() >= 3;
        String[] names = {animalId > 0 ? "Animal" : "Info", "Photos", "Save"};
        boolean[] done = {infoDone, photosDone, false};
        int current = photosDone ? 2 : 1;
        LinearLayout steps = v(R.id.steps);
        steps.removeAllViews();
        for (int i = 0; i < names.length; i++) {
            if (i > 0) {
                View line = new View(this);
                line.setBackgroundColor(done[i - 1] ? Ui.OK : Ui.LINE);
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, (int) (3 * dp), 1);
                lp.bottomMargin = (int) (16 * dp);
                steps.addView(line, lp);
            }
            LinearLayout st = new LinearLayout(this);
            st.setOrientation(LinearLayout.VERTICAL);
            st.setGravity(android.view.Gravity.CENTER_HORIZONTAL);
            boolean on = done[i] || i == current;
            TextView num = IdentifyActivity.text(this, done[i] ? "✓" : String.valueOf(i + 1), on ? 0xFF04120E : Ui.INK, 16);
            num.setGravity(android.view.Gravity.CENTER);
            num.setTypeface(null, android.graphics.Typeface.BOLD);
            android.graphics.drawable.GradientDrawable c = new android.graphics.drawable.GradientDrawable();
            c.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            c.setColor(on ? Ui.OK : Ui.PANEL);
            c.setStroke((int) (2 * dp), on ? 0xFF5CF59A : Ui.LINE);
            num.setBackground(c);
            st.addView(num, new LinearLayout.LayoutParams((int) (36 * dp), (int) (36 * dp)));
            TextView lab = IdentifyActivity.text(this, names[i], i == current ? Ui.OK : Ui.INK, 13);
            lab.setTypeface(null, i == current ? android.graphics.Typeface.BOLD : android.graphics.Typeface.NORMAL);
            st.addView(lab);
            steps.addView(st);
        }
        // Checklist: the usual set is front, left and right of the same body part.
        LinearLayout list = v(R.id.checklist);
        list.removeAllViews();
        String[][] items = {{"front", "Front view"}, {"left", "Left side"}, {"right", "Right side"}};
        for (String[] it : items) {
            boolean have = views.contains(it[0]);
            LinearLayout row = new LinearLayout(this);
            row.setGravity(android.view.Gravity.CENTER_VERTICAL);
            row.setPadding(0, (int) (5 * dp), 0, (int) (5 * dp));
            row.addView(IdentifyActivity.text(this, it[1], Ui.INK, 15), new LinearLayout.LayoutParams(0, -2, 1));
            TextView mark = IdentifyActivity.text(this, have ? "✓" : "", 0xFF04120E, 14);
            mark.setGravity(android.view.Gravity.CENTER);
            mark.setTypeface(null, android.graphics.Typeface.BOLD);
            android.graphics.drawable.GradientDrawable c = new android.graphics.drawable.GradientDrawable();
            c.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            c.setColor(have ? Ui.OK : 0x00000000);
            c.setStroke((int) (2 * dp), have ? Ui.OK : Ui.MUTED);
            mark.setBackground(c);
            mark.setContentDescription(it[1] + (have ? ": taken" : ": not yet"));
            row.addView(mark, new LinearLayout.LayoutParams((int) (24 * dp), (int) (24 * dp)));
            list.addView(row);
        }
        TextView count = IdentifyActivity.text(this, photos.size() + " photo(s) added" + (photos.size() < 3 ? " · 3 or more recommended" : ""),
                photos.size() >= 3 ? Ui.OK : Ui.WARN, 13);
        count.setPadding(0, (int) (4 * dp), 0, 0);
        list.addView(count);
    }

    private String field(int id) {
        return ((EditText) v(id)).getText().toString().trim();
    }

    private void save() {
        TextView status = v(R.id.status);
        String dob = field(R.id.dob);
        if (!dob.isEmpty() && !dob.matches("\\d{4}-\\d{2}-\\d{2}")) {
            status.setText("Date of birth must look like 2024-03-15.");
            return;
        }
        if (animalId > 0 && photos.isEmpty()) {
            status.setText("Add at least one photo.");
            return;
        }
        if (animalId == 0 && photos.size() < 3) {
            new AlertDialog.Builder(this).setMessage(photos.isEmpty()
                    ? "Register without photos? The animal cannot be identified until photos are enrolled."
                    : "Only " + photos.size() + " photo(s). At least 3 are recommended. Save anyway?")
                    .setPositiveButton("Save", (d, w) -> enqueue())
                    .setNegativeButton(android.R.string.cancel, null).show();
            return;
        }
        enqueue();
    }

    private void enqueue() {
        LocalDb db = LocalDb.get(this);
        String animalRef = null;
        String label = abisId;
        if (animalId == 0) {
            OutboxItem a = new OutboxItem();
            a.kind = OutboxItem.ANIMAL;
            a.clientRef = newRef();
            a.payload = new JSONObject();
            ApiClient.put(a.payload, "species", selectedCode(species));
            ApiClient.put(a.payload, "sex", selectedCode((Spinner) v(R.id.sex)));
            String[][] f = {{"name", field(R.id.name)}, {"date_of_birth", field(R.id.dob)}, {"color", field(R.id.color)},
                    {"ear_tag", field(R.id.ear_tag)}, {"rfid", field(R.id.rfid)}, {"owner_name", field(R.id.owner)}};
            for (String[] kv : f) if (!kv[1].isEmpty()) ApiClient.put(a.payload, kv[0], kv[1]);
            db.add(a);
            animalRef = a.clientRef;
            label = field(R.id.name).isEmpty() ? "new " + selectedCode(species) : field(R.id.name);
        }
        // One enrollment request per method + view (the server records one view per request).
        final List<String> enrollRefs = new ArrayList<>();
        Map<String, List<String>> groups = new LinkedHashMap<>();
        for (String[] p : photos) {
            String k = p[1] + "|" + p[2];
            if (!groups.containsKey(k)) groups.put(k, new ArrayList<>());
            groups.get(k).add(p[0]);
        }
        for (Map.Entry<String, List<String>> g : groups.entrySet()) {
            String[] k = g.getKey().split("\\|");
            OutboxItem e = new OutboxItem();
            e.kind = OutboxItem.ENROLL;
            e.clientRef = newRef();
            e.payload = new JSONObject();
            if (animalId > 0) ApiClient.put(e.payload, "animal_id", animalId);
            else ApiClient.put(e.payload, "animal_ref", animalRef);
            ApiClient.put(e.payload, "animal_label", label);
            ApiClient.put(e.payload, "biometric_type", k[0]);
            ApiClient.put(e.payload, "view", k[1]);
            e.photos.addAll(g.getValue());
            db.add(e);
            enrollRefs.add(e.clientRef);
        }
        photos.clear();
        v(R.id.save).setEnabled(false);
        ((TextView) v(R.id.status)).setText("Saved on the phone. Sending…");
        final String animalRefF = animalRef;
        syncNow(r -> showOutcome(animalRefF, enrollRefs, r));
    }

    @Override
    protected void onError(Exception e) {
        // The work is already queued; a failed send only means it waits for the next sync.
        alert("Saved on the phone", "It will be sent at the next sync.\n(" + e.getMessage() + ")");
        v(R.id.save).setEnabled(true);
    }

    private void showOutcome(String animalRef, List<String> enrollRefs, SyncEngine.Result r) {
        StringBuilder msg = new StringBuilder();
        LocalDb db = LocalDb.get(this);
        if (animalRef != null) {
            OutboxItem a = db.byClientRef(animalRef);
            if (a != null && OutboxItem.DONE.equals(a.status)) msg.append("Registered as ").append(a.serverLabel).append(".\n");
            else if (a != null && OutboxItem.FAILED.equals(a.status)) msg.append("Registration refused: ").append(a.lastError).append("\n");
            else msg.append("Saved offline. It will be registered at the next sync (").append(r.stoppedBecause).append(").\n");
        }
        int accepted = 0, rejected = 0;
        StringBuilder reasons = new StringBuilder();
        int queued = 0;
        for (String ref : enrollRefs) {
            OutboxItem it = db.byClientRef(ref);
            if (it == null) continue;
            if (OutboxItem.FAILED.equals(it.status)) reasons.append("• ").append(it.lastError).append("\n");
            if (OutboxItem.PENDING.equals(it.status)) queued += it.photos.size();
            if (it.result == null) continue;
            try {
                JSONObject res = new JSONObject(it.result);
                accepted += res.optInt("accepted");
                rejected += res.optInt("rejected");
                JSONArray rs = res.optJSONArray("results");
                for (int i = 0; rs != null && i < rs.length(); i++) {
                    JSONObject x = rs.getJSONObject(i);
                    if (!"accepted".equals(x.optString("status"))) reasons.append("• ").append(x.optString("reason")).append("\n");
                }
            } catch (Exception ignored) { }
        }
        if (queued > 0 && animalRef == null) msg.append(queued).append(" photo(s) saved offline, sent at the next sync.\n");
        if (accepted + rejected > 0 || reasons.length() > 0) {
            msg.append(accepted).append(" photo(s) enrolled, ").append(rejected).append(" rejected.\n").append(reasons);
        }
        new AlertDialog.Builder(this).setTitle("Done").setMessage(msg.toString().trim())
                .setPositiveButton(android.R.string.ok, (d, w) -> finish()).setCancelable(false).show();
    }
}

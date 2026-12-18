package org.abis.mobile;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/** Animal profile (SRS 3.1B "view animal profiles"): details, enrollment photos, recent observations. */
public class AnimalActivity extends BaseActivity {
    private long id;
    private JSONObject animal;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_animal);
        header("Animal Profile", "Animal information and biometric records");
        id = getIntent().getLongExtra("id", 0);
        v(R.id.enroll).setEnabled(Session.can(this, "enroll.write"));
        v(R.id.observe).setEnabled(Session.can(this, "animals.write"));
        v(R.id.enroll).setOnClickListener(x -> {
            if (animal == null) return;
            startActivity(new Intent(this, RegisterActivity.class).putExtra("animal_id", id)
                    .putExtra("abis_id", animal.optString("abis_id")).putExtra("species", animal.optString("species")));
        });
        v(R.id.observe).setOnClickListener(x -> {
            if (animal == null) return;
            startActivity(new Intent(this, ObservationActivity.class).putExtra("abis_id", animal.optString("abis_id")));
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        load();
    }

    private void load() {
        bg(() -> {
            try {
                return Session.api(this).animal(id);
            } catch (ApiException e) {
                if (!e.isTransient()) throw e;
                for (JSONObject a : LocalDb.get(this).searchAnimals("", 100000)) {
                    if (a.optLong("id") == id) {
                        ApiClient.put(a, "offline", true);
                        return a;
                    }
                }
                throw e;
            }
        }, this::show);
    }

    private static String str(JSONObject a, String k) {
        return a.isNull(k) || a.optString(k).trim().isEmpty() ? null : a.optString(k).trim();
    }

    private void show(JSONObject a) {
        animal = a;
        setHeaderSubtitle(a.optString("abis_id"));
        float dp = getResources().getDisplayMetrics().density;
        String species = AnimalsActivity.cap(a.has("species_name") ? a.optString("species_name") : a.optString("species"));
        ((TextView) v(R.id.title)).setText(str(a, "name") != null ? str(a, "name") : species);
        ((TextView) v(R.id.abis_id)).setText(a.optString("abis_id"));
        String en = a.optString("enrollment_status");
        Ui.pill(v(R.id.enroll_pill), "enrolled".equals(en) ? "✓ Enrolled" : AnimalsActivity.cap(en.replace('_', ' ')),
                "enrolled".equals(en) ? Ui.OK : "partial".equals(en) ? Ui.WARN : Ui.BAD);
        TextView status = v(R.id.status_pill);
        boolean active = "active".equals(a.optString("status"));
        status.setVisibility(active ? View.GONE : View.VISIBLE);
        if (!active) Ui.pill(status, a.optString("status"), Ui.MUTED);

        // Key facts beside the photo, one per line (mockup): species, sex, birth date with age, RFID or ear tag.
        java.util.List<String> sum = new java.util.ArrayList<>();
        if (str(a, "name") != null) sum.add(species + (str(a, "breed") != null ? " \u00b7 " + str(a, "breed") : ""));
        else if (str(a, "breed") != null) sum.add(str(a, "breed"));
        if ("female".equals(a.optString("sex"))) sum.add("\u2640  Female");
        else if ("male".equals(a.optString("sex"))) sum.add("\u2642  Male");
        String age = AnimalsActivity.age(str(a, "date_of_birth"));
        if (age != null) sum.add("\u25f7  " + str(a, "date_of_birth") + " (" + age + ")");
        if (str(a, "rfid") != null) sum.add("RFID  " + str(a, "rfid"));
        else if (str(a, "ear_tag") != null) sum.add("Tag  " + str(a, "ear_tag"));
        ((TextView) v(R.id.summary)).setText(android.text.TextUtils.join("\n", sum));

        // Facts as label / value rows; fields with no value are left out.
        LinearLayout facts = v(R.id.facts);
        facts.removeAllViews();
        String[][] rows = {
                {"Species", species}, {"Breed", str(a, "breed")}, {"Date of birth", str(a, "date_of_birth")},
                {"Colour", str(a, "color")}, {"Ear tag", str(a, "ear_tag")}, {"RFID", str(a, "rfid")},
                {"Owner", str(a, "owner_name")}, {"Farm", str(a, "farm")}, {"Registered", str(a, "registered_at") == null ? null : str(a, "registered_at") + " UTC"},
        };
        int shown = 0;
        for (String[] r : rows) {
            if (r[1] == null || r[1].isEmpty()) continue;
            facts.addView(factRow(r[0], r[1], shown++ > 0, dp));
        }
        if (shown == 0) facts.addView(IdentifyActivity.text(this, "No details recorded.", Ui.MUTED, 14));
        TextView note = v(R.id.details);
        note.setVisibility(a.optBoolean("offline") ? View.VISIBLE : View.GONE);
        note.setText("Offline: details saved at the last sync. Observations need a connection; photos show if they were opened before.");

        LinearLayout obs = v(R.id.observations);
        obs.removeAllViews();
        JSONArray o = a.optJSONArray("recent_observations");
        for (int i = 0; o != null && i < o.length() && i < 8; i++) {
            JSONObject x = o.optJSONObject(i);
            String where = str(x, "camera") != null ? str(x, "camera") : str(x, "location") != null ? str(x, "location") : "phone / upload";
            String verified = x.optString("verification_status");
            // Observations use verified / manual; identification events use verified_correct / verified_wrong.
            boolean ok = "verified_correct".equals(verified) || "verified".equals(verified);
            boolean wrong = "verified_wrong".equals(verified) || "verified_incorrect".equals(verified);
            String what = x.isNull("confidence") ? "Observation recorded" : "Identified by photo";
            String conf = x.isNull("confidence") ? "" : String.format(java.util.Locale.US, " \u00b7 similarity %.3f", x.optDouble("confidence"));
            obs.addView(activityRow((ok ? "\u2713 " : wrong ? "\u2717 " : "\u2022 ") + what, where + conf + (verified.isEmpty() || "unverified".equals(verified)
                    ? "" : "\n" + ("manual".equals(verified) ? "entered by hand" : verified.replace('_', ' '))), x.optString("observed_at"), ok ? Ui.OK : wrong ? Ui.BAD : Ui.ACCENT, i > 0, dp));
        }
        if (o == null || o.length() == 0) obs.addView(IdentifyActivity.text(this, a.optBoolean("offline") ? "Needs a connection." : "None yet.", Ui.MUTED, 14));

        // Photos: the first enrollment photo large; tap a small one to show it large.
        LinearLayout strip = v(R.id.photos);
        strip.removeAllViews();
        JSONArray imgs = a.optJSONArray("images");
        long heroId = a.isNull("photo_id") ? 0 : a.optLong("photo_id");
        for (int i = 0; imgs != null && i < imgs.length(); i++) {
            if ("enrollment".equals(imgs.optJSONObject(i).optString("purpose"))) { heroId = imgs.optJSONObject(i).optLong("id"); break; }
        }
        if (heroId == 0 && imgs != null && imgs.length() > 0) heroId = imgs.optJSONObject(0).optLong("id");
        final ImageView hero = v(R.id.hero);
        hero.setClipToOutline(true);
        hero.setVisibility(heroId > 0 ? View.VISIBLE : View.GONE);
        v(R.id.no_photo).setVisibility(heroId > 0 ? View.GONE : View.VISIBLE);
        Thumbs.load(this, heroId, hero);
        // Labelled thumbnails (mockup "Identification": Face / Body / Coat Pattern); the label is the biometric type
        // the photo was enrolled as, else what it was taken for.
        int enrolledPhotos = 0;
        for (int i = 0; imgs != null && i < imgs.length() && i < 12; i++) {
            JSONObject img = imgs.optJSONObject(i);
            final long imageId = img.optLong("id");
            if (!img.isNull("biometric_type")) enrolledPhotos++;
            LinearLayout cell = new LinearLayout(this);
            cell.setOrientation(LinearLayout.VERTICAL);
            cell.setGravity(android.view.Gravity.CENTER_HORIZONTAL);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
            lp.rightMargin = (int) (10 * dp);
            final ImageView iv = new ImageView(this);
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            iv.setBackgroundResource(R.drawable.photo_bg);
            iv.setClipToOutline(true);
            String label = !img.isNull("biometric_type") ? AnimalsActivity.cap(img.optString("biometric_type"))
                    : AnimalsActivity.cap(img.optString("purpose"));
            iv.setContentDescription(label + " photo " + (i + 1));
            iv.setOnClickListener(x -> Thumbs.load(this, imageId, hero));
            cell.addView(iv, new LinearLayout.LayoutParams((int) (104 * dp), (int) (84 * dp)));
            TextView cap = IdentifyActivity.text(this, label, Ui.INK, 13);
            cap.setPadding(0, (int) (4 * dp), 0, 0);
            cell.addView(cap);
            strip.addView(cell, lp);
            Thumbs.load(this, imageId, iv);
        }
        int total = imgs == null ? 0 : imgs.length();
        ((TextView) v(R.id.bio_summary)).setText(total == 0 ? "No photos yet. Use \"+ Add photos\"."
                : total + " photo(s) · " + enrolledPhotos + " used for matching" + (total > 12 ? " · showing the latest 12" : "") + ". Tap one to see it large.");
    }

    /** Label on the left, value on the right; a thin line above every row but the first. */
    private View factRow(String label, String value, boolean divider, float dp) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setPadding(0, (int) (9 * dp), 0, (int) (9 * dp));
        if (divider) row.setBackground(divider(dp));
        TextView l = IdentifyActivity.text(this, label, Ui.MUTED, 14);
        row.addView(l, new LinearLayout.LayoutParams(0, -2, 1));
        TextView r = IdentifyActivity.text(this, value, Ui.INK, 14);
        r.setGravity(android.view.Gravity.END);
        row.addView(r, new LinearLayout.LayoutParams(0, -2, 1.4f));
        return row;
    }

    /** Recent-activity row: coloured title with details below, time (UTC) on the right. */
    private View activityRow(String title, String sub, String at, int color, boolean divider, float dp) {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(android.view.Gravity.CENTER_VERTICAL);
        row.setPadding(0, (int) (9 * dp), 0, (int) (9 * dp));
        if (divider) row.setBackground(divider(dp));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        TextView t = IdentifyActivity.text(this, title, color, 15);
        t.setTypeface(null, android.graphics.Typeface.BOLD);
        col.addView(t);
        col.addView(IdentifyActivity.text(this, sub, Ui.MUTED, 13));
        row.addView(col, new LinearLayout.LayoutParams(0, -2, 1));
        String when = at.length() >= 16 ? at.substring(0, 10) + "\n" + at.substring(11, 16) + " UTC" : at;
        TextView w = IdentifyActivity.text(this, when, Ui.INK, 13);
        w.setGravity(android.view.Gravity.END);
        row.addView(w);
        return row;
    }

    /** 1 px line along the top edge. */
    private static android.graphics.drawable.Drawable divider(float dp) {
        android.graphics.drawable.ShapeDrawable top = new android.graphics.drawable.ShapeDrawable(new android.graphics.drawable.shapes.Shape() {
            @Override
            public void draw(android.graphics.Canvas c, android.graphics.Paint p) {
                p.setColor(Ui.LINE);
                p.setStrokeWidth(Math.max(1, dp));
                c.drawLine(0, 0, getWidth(), 0, p);
            }
        });
        return top;
    }

    @Override
    protected void onError(Exception e) {
        // Photo download failures should not hide the rest of the profile.
        if (animal == null) super.onError(e);
    }
}

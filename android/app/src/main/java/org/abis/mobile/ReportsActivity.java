package org.abis.mobile;

import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/**
 * Reports & Analytics: the server dashboard as of the last sync (kept on the phone, so it also shows offline).
 * Only counts the server really has are shown; there is no accuracy figure because the phone cannot measure one.
 */
public class ReportsActivity extends BaseActivity {
    static final int[] SPECIES_COLORS = {0xFF2DD4BF, 0xFFFBBF24, 0xFF38BDF8, 0xFFC084FC, 0xFFF472B6, 0xFFFB923C, 0xFF4ADE80, 0xFF94A3B8};

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_reports);
        setupNav(R.id.nav_reports);
        Button refresh = header("Reports & Analytics", "Figures from the ABIS server");
        refresh.setText("↻");
        refresh.setTextSize(22);
        refresh.setContentDescription("Refresh figures");
        refresh.setVisibility(View.VISIBLE);
        refresh.setOnClickListener(x -> refresh(true));
    }

    @Override
    protected void onResume() {
        super.onResume();
        render();
        refresh(false);
    }

    private void refresh(final boolean manual) {
        v(R.id.header_action).setEnabled(false);
        syncNow(r -> {
            v(R.id.header_action).setEnabled(true);
            render();
            if (manual) toast(r.stoppedBecause == null ? "Figures updated from the server." : "Server not reachable. Showing the last figures.");
        });
    }

    @Override
    protected void onError(Exception e) {
        v(R.id.header_action).setEnabled(true);
        render();
    }

    private void render() {
        String raw = LocalDb.get(this).meta("dashboard");
        TextView note = v(R.id.note);
        if (raw == null) {
            setHeaderSubtitle("No figures yet");
            note.setText("Connect to the ABIS server once (farm Wi-Fi) to load the figures. They are then kept on this phone.");
            return;
        }
        JSONObject d;
        try {
            d = new JSONObject(raw);
        } catch (Exception e) {
            return;
        }
        String asOf = d.optString("fetched_at", "");
        setHeaderSubtitle("Figures from the ABIS server" + (asOf.isEmpty() ? "" : ", as of " + asOf));
        ((TextView) v(R.id.k_animals)).setText(String.valueOf(d.optInt("registered_animals")));
        ((TextView) v(R.id.k_today)).setText(String.valueOf(d.optInt("identifications_today")));
        ((TextView) v(R.id.k_enrolled)).setText(String.valueOf(d.optInt("enrolled_animals")));
        ((TextView) v(R.id.k_unknown)).setText(String.valueOf(d.optInt("open_unknowns")));
        results(d.optJSONArray("today_by_result"));
        species(d.optJSONArray("species_counts"));
        activity(d.optJSONArray("recent_events"));
        note.setText("\"Unknown\" counts animals photographed but not yet registered. Similarity is the match score of one photo, "
                + "not an accuracy figure. Times are UTC.");
    }

    private int dp(float v) { return (int) (v * getResources().getDisplayMetrics().density); }

    /** One bar per outcome, longest = most frequent today. Each bar has its label and number. */
    private void results(JSONArray arr) {
        LinearLayout box = v(R.id.results);
        box.removeAllViews();
        String[] order = {"confirmed", "uncertain", "unknown", "rejected_image"};
        String[] names = {"Confirmed", "Possible match", "Unknown animal", "Photo not usable"};
        int[] counts = new int[order.length];
        int max = 0, total = 0;
        for (int i = 0; arr != null && i < arr.length(); i++) {
            JSONObject r = arr.optJSONObject(i);
            for (int k = 0; k < order.length; k++) if (order[k].equals(r.optString("result"))) counts[k] += r.optInt("n");
        }
        for (int c : counts) { max = Math.max(max, c); total += c; }
        for (int k = 0; k < order.length; k++) {
            int color = IdentifyActivity.colorFor(order[k]);
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(7), 0, 0);
            TextView label = IdentifyActivity.text(this, names[k], Ui.INK, 14);
            row.addView(label, new LinearLayout.LayoutParams(dp(128), -2));
            LinearLayout track = new LinearLayout(this);
            track.setBackground(Ui.card(this, 0xFF0A1C18, 0xFF173F35));
            View fill = new View(this);
            fill.setBackground(Ui.card(this, color, color));
            track.addView(fill, new LinearLayout.LayoutParams(0, -1, counts[k]));
            track.addView(new View(this), new LinearLayout.LayoutParams(0, -1, Math.max(max, 1) - counts[k]));
            row.addView(track, new LinearLayout.LayoutParams(0, dp(12), 1));
            TextView n = IdentifyActivity.text(this, String.valueOf(counts[k]), color, 15);
            n.setGravity(Gravity.END);
            n.setTypeface(null, android.graphics.Typeface.BOLD);
            row.addView(n, new LinearLayout.LayoutParams(dp(40), -2));
            box.addView(row);
        }
        if (total == 0) {
            TextView t = IdentifyActivity.text(this, "No identifications yet today.", Ui.MUTED, 13);
            t.setPadding(0, dp(8), 0, 0);
            box.addView(t);
        }
    }

    private void species(JSONArray arr) {
        LinearLayout legend = v(R.id.legend);
        legend.removeAllViews();
        // Only species that have animals: the server lists every configured species, most with none.
        java.util.List<JSONObject> rows = new java.util.ArrayList<>();
        for (int i = 0; arr != null && i < arr.length(); i++) if (arr.optJSONObject(i).optInt("n") > 0) rows.add(arr.optJSONObject(i));
        int n = rows.size();
        int[] values = new int[n];
        int total = 0;
        for (int i = 0; i < n; i++) { values[i] = rows.get(i).optInt("n"); total += values[i]; }
        ((DonutView) v(R.id.donut)).setData(values, SPECIES_COLORS, String.valueOf(total), total == 1 ? "animal" : "animals");
        for (int i = 0; i < n; i++) {
            JSONObject s = rows.get(i);
            int color = SPECIES_COLORS[i % SPECIES_COLORS.length];
            LinearLayout row = new LinearLayout(this);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(3), 0, dp(3));
            TextView dot = IdentifyActivity.text(this, "●", color, 14);
            row.addView(dot);
            TextView name = IdentifyActivity.text(this, "  " + AnimalsActivity.cap(s.optString("name")), Ui.INK, 14);
            row.addView(name, new LinearLayout.LayoutParams(0, -2, 1));
            String pct = total == 0 ? "" : String.format(Locale.US, "  %.0f%%", 100.0 * values[i] / total);
            TextView num = IdentifyActivity.text(this, values[i] + pct, Ui.MUTED, 13);
            row.addView(num);
            legend.addView(row);
        }
    }

    private void activity(JSONArray ev) {
        LinearLayout box = v(R.id.activity);
        box.removeAllViews();
        int shown = 0;
        for (int i = 0; ev != null && i < ev.length() && shown < 8; i++, shown++) {
            final JSONObject e = ev.optJSONObject(i);
            String result = e.optString("result");
            LinearLayout row = new LinearLayout(this);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setPadding(0, dp(10), 0, 0);
            ImageView iv = new ImageView(this);
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            iv.setBackgroundResource(R.drawable.photo_bg);
            iv.setClipToOutline(true);
            Thumbs.load(this, e.optLong("image_id"), iv);
            row.addView(iv, new LinearLayout.LayoutParams(dp(64), dp(52)));
            LinearLayout col = new LinearLayout(this);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setPadding(dp(12), 0, dp(6), 0);
            String species = e.isNull("species") ? "Animal" : AnimalsActivity.cap(e.optString("species"));
            String title = "confirmed".equals(result) ? species + " identified"
                    : "uncertain".equals(result) ? species + " · possible match"
                    : "unknown".equals(result) ? "Unknown " + species.toLowerCase(Locale.US)
                    : "Photo not usable";
            TextView t = IdentifyActivity.text(this, title, Ui.INK, 15);
            t.setTypeface(null, android.graphics.Typeface.BOLD);
            t.setSingleLine(true);
            col.addView(t);
            String id = !e.isNull("abis_id") ? "ID: " + e.optString("abis_id") : !e.isNull("temp_id") ? "Temp ID: " + e.optString("temp_id") : "";
            TextView sub = IdentifyActivity.text(this, id, 0xFF5EEAD4, 13);
            sub.setSingleLine(true);
            if (!id.isEmpty()) col.addView(sub);
            row.addView(col, new LinearLayout.LayoutParams(0, -2, 1));
            LinearLayout right = new LinearLayout(this);
            right.setOrientation(LinearLayout.VERTICAL);
            right.setGravity(Gravity.END);
            TextView pill = new TextView(this);
            pill.setPadding(dp(8), dp(2), dp(8), dp(2));
            pill.setTextSize(12);
            pill.setTypeface(null, android.graphics.Typeface.BOLD);
            Ui.pill(pill, e.isNull("similarity") ? ("rejected_image".equals(result) ? "not usable" : result.replace('_', ' ')) : String.format(Locale.US, "✓ %.3f", e.optDouble("similarity")),
                    IdentifyActivity.colorFor(result));
            if (!"confirmed".equals(result) && !e.isNull("similarity"))
                pill.setText(String.format(Locale.US, "%.3f", e.optDouble("similarity")));
            right.addView(pill);
            String at = e.optString("created_at");
            TextView time = IdentifyActivity.text(this, at.length() >= 16 ? at.substring(11, 16) : at, Ui.MUTED, 12);
            time.setPadding(0, dp(3), 0, 0);
            right.addView(time);
            row.addView(right);
            if (!e.isNull("animal_id")) row.setOnClickListener(x ->
                    startActivity(new Intent(this, AnimalActivity.class).putExtra("id", e.optLong("animal_id"))));
            box.addView(row);
        }
        if (shown == 0) {
            TextView t = IdentifyActivity.text(this, "No identifications yet.", Ui.MUTED, 13);
            t.setPadding(0, dp(8), 0, 0);
            box.addView(t);
        }
    }
}

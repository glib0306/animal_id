package org.abis.mobile;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Animal registry: photo cards, search, and species chips with counts.
 * Uses the server when reachable, otherwise the list saved at the last sync (photos come from the phone's cache).
 * With extra "pick" = true it returns the chosen animal (abis_id, id) instead of opening its profile.
 */
public class AnimalsActivity extends BaseActivity {
    private final List<JSONObject> rows = new ArrayList<>();
    private ArrayAdapter<JSONObject> adapter;
    private final Handler handler = new Handler();
    private int generation;
    private String speciesFilter;   // null = all
    private String source = "";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_animals);
        final boolean pick = getIntent().getBooleanExtra("pick", false);
        if (pick) {
            v(R.id.nav_bar).setVisibility(View.GONE);
            header("Choose animal", "Tap the animal you are recording");
        } else {
            android.widget.Button add = header("Animal Registry", "Animals, profiles and photos");
            if (Session.can(this, "animals.write")) {
                add.setText("+ Add");
                add.setVisibility(View.VISIBLE);
                add.setOnClickListener(x -> startActivity(new Intent(this, RegisterActivity.class)));
            }
        }
        setupNav(R.id.nav_animals);
        adapter = new ArrayAdapter<JSONObject>(this, R.layout.item_animal, new ArrayList<>()) {
            @Override
            public View getView(int pos, View row, ViewGroup parent) {
                if (row == null) {
                    row = getLayoutInflater().inflate(R.layout.item_animal, parent, false);
                    row.findViewById(R.id.photo).setClipToOutline(true);
                }
                bindRow(row, getItem(pos));
                return row;
            }
        };
        ListView list = v(R.id.list);
        list.setAdapter(adapter);
        list.setOnItemClickListener((p, vw, pos, id) -> {
            JSONObject a = adapter.getItem(pos);
            if (pick) {
                setResult(RESULT_OK, new Intent().putExtra("abis_id", a.optString("abis_id")).putExtra("id", a.optLong("id")));
                finish();
            } else {
                startActivity(new Intent(this, AnimalActivity.class).putExtra("id", a.optLong("id")));
            }
        });
        ((EditText) v(R.id.search)).addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) { }
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) { }
            @Override public void afterTextChanged(Editable s) {
                handler.removeCallbacksAndMessages(null);
                handler.postDelayed(() -> load(s.toString()), 300);
            }
        });
        load("");
    }

    private void load(final String q) {
        final int gen = ++generation;
        bg(() -> {
            List<JSONObject> out = new ArrayList<>();
            String src;
            try {
                JSONArray arr = Session.api(this).animals(q, 500).getJSONArray("rows");
                for (int i = 0; i < arr.length(); i++) out.add(arr.getJSONObject(i));
                src = "From server";
            } catch (ApiException e) {
                if (!e.isTransient()) throw e;
                out = LocalDb.get(this).searchAnimals(q, 500);
                String last = LocalDb.get(this).meta("last_sync");
                src = "Offline · list saved at last sync" + (last != null ? " (" + last + ")" : "");
            }
            return new Object[]{out, src};
        }, r -> {
            if (gen != generation) return;   // a newer search has started
            @SuppressWarnings("unchecked") List<JSONObject> out = (List<JSONObject>) r[0];
            rows.clear();
            rows.addAll(out);
            source = (String) r[1];
            showChips();
            applyFilter();
        });
    }

    /** One chip per species present in the result, with its count; "All" first. */
    private void showChips() {
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (JSONObject a : rows) {
            String sp = a.optString("species");
            counts.put(sp, counts.containsKey(sp) ? counts.get(sp) + 1 : 1);
        }
        if (speciesFilter != null && !counts.containsKey(speciesFilter)) speciesFilter = null;
        LinearLayout box = v(R.id.chips);
        box.removeAllViews();
        box.addView(chip("All (" + rows.size() + ")", null));
        for (Map.Entry<String, Integer> e : counts.entrySet()) box.addView(chip(cap(e.getKey()) + " (" + e.getValue() + ")", e.getKey()));
        v(R.id.chips_scroll).setVisibility(counts.size() > 1 ? View.VISIBLE : View.GONE);
    }

    private TextView chip(String label, final String species) {
        float dp = getResources().getDisplayMetrics().density;
        TextView t = new TextView(this);
        t.setText(label);
        t.setTextSize(14);
        t.setTextColor(Ui.INK);
        t.setBackgroundResource(R.drawable.chip);
        t.setPadding((int) (16 * dp), (int) (7 * dp), (int) (16 * dp), (int) (7 * dp));
        t.setSelected(species == null ? speciesFilter == null : species.equals(speciesFilter));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.rightMargin = (int) (8 * dp);
        t.setLayoutParams(lp);
        t.setOnClickListener(x -> {
            speciesFilter = species;
            showChips();
            applyFilter();
        });
        return t;
    }

    private void applyFilter() {
        adapter.clear();
        int n = 0;
        for (JSONObject a : rows) {
            if (speciesFilter == null || speciesFilter.equals(a.optString("species"))) {
                adapter.add(a);
                n++;
            }
        }
        ((TextView) v(R.id.source)).setText(source + " · " + n + " animal(s)");
    }

    /** One card: photo (or species code until it loads), ID, name or species, sex, age, breed, enrollment pill. */
    private void bindRow(View row, JSONObject a) {
        String id = a.optString("abis_id");
        int dash = id.indexOf('-');
        ((TextView) row.findViewById(R.id.badge)).setText(dash > 0 ? id.substring(0, dash) : "?");
        Thumbs.load(this, a.isNull("photo_id") ? 0 : a.optLong("photo_id"), (ImageView) row.findViewById(R.id.photo));
        ((TextView) row.findViewById(R.id.abis_id)).setText(id);
        String species = cap(a.optString("species"));
        ((TextView) row.findViewById(R.id.title)).setText(a.isNull("name") ? species : a.optString("name"));
        // Line 1: sex (coloured symbol) and age, as in the mockup. Line 2: species (when a name is shown), breed, tag.
        android.text.SpannableStringBuilder sub = new android.text.SpannableStringBuilder();
        String sex = a.optString("sex");
        if ("female".equals(sex) || "male".equals(sex)) {
            boolean f = "female".equals(sex);
            sub.append(f ? "♀" : "♂", new android.text.style.ForegroundColorSpan(f ? 0xFFF472B6 : 0xFF38BDF8), 0);
            sub.append(f ? " Female" : " Male");
        }
        String age = age(a.isNull("date_of_birth") ? null : a.optString("date_of_birth"));
        if (age != null) sub.append(sub.length() > 0 ? "     " : "").append("◷ ").append(age);
        ((TextView) row.findViewById(R.id.sub)).setText(sub.length() == 0 ? "No details yet" : sub);
        List<String> more = new ArrayList<>();
        if (!a.isNull("name")) more.add(species);
        if (!a.isNull("breed")) more.add(a.optString("breed"));
        if (!a.isNull("ear_tag")) more.add("tag " + a.optString("ear_tag"));
        TextView sub2 = row.findViewById(R.id.sub2);
        sub2.setText(android.text.TextUtils.join("  ·  ", more));
        sub2.setVisibility(more.isEmpty() ? View.GONE : View.VISIBLE);
        String st = a.optString("enrollment_status");
        int color = "enrolled".equals(st) ? Ui.OK : "partial".equals(st) ? Ui.WARN : Ui.BAD;
        Ui.pill(row.findViewById(R.id.status), cap(st.replace('_', ' ')), color);
    }

    static String cap(String s) {
        return s == null || s.isEmpty() ? "" : s.substring(0, 1).toUpperCase(Locale.US) + s.substring(1);
    }

    /** "2.8 years" / "7 months" from a YYYY-MM-DD date of birth; null if unknown. */
    static String age(String dob) {
        if (dob == null || dob.length() < 10) return null;
        try {
            int y = Integer.parseInt(dob.substring(0, 4)), m = Integer.parseInt(dob.substring(5, 7)), d = Integer.parseInt(dob.substring(8, 10));
            Calendar now = Calendar.getInstance();
            int months = (now.get(Calendar.YEAR) - y) * 12 + (now.get(Calendar.MONTH) + 1 - m) - (now.get(Calendar.DAY_OF_MONTH) < d ? 1 : 0);
            if (months < 0) return null;
            return months < 24 ? months + " month" + (months == 1 ? "" : "s") : String.format(Locale.US, "%.1f years", months / 12.0);
        } catch (NumberFormatException e) {
            return null;
        }
    }
}

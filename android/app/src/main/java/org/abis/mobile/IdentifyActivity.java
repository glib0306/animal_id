package org.abis.mobile;

import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.List;
import java.util.Locale;

/**
 * Identify an animal from a photo (SRS 3.1B, 5.3). The request goes through the sync queue, so a photo
 * taken without a connection is identified automatically once the phone is back on the farm network.
 */
public class IdentifyActivity extends BaseActivity {
    private Spinner species, btype;
    private TextView state;
    private LinearLayout results;
    private long itemId;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_identify);
        setupNav(R.id.nav_identify);
        header("Live Identification", "Photograph an animal to find it");
        species = speciesSpinner(R.id.species, true, "");
        btype = simpleSpinner(R.id.btype, BIOMETRIC_TYPES, "body");
        state = v(R.id.state);
        results = v(R.id.results);
        v(R.id.photo).setOnClickListener(x -> choosePhoto());

        Intent in = getIntent();
        if (saved == null && Intent.ACTION_SEND.equals(in.getAction())) {
            Uri uri = in.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri != null) {
                state.setText("Preparing shared photo…");
                importPhoto(uri);
            }
        }
    }

    @Override
    protected void onPhotoReady(File photo) {
        ImageView pv = v(R.id.preview);
        pv.setImageBitmap(Photos.thumbnail(photo.getAbsolutePath(), 900));
        pv.setVisibility(View.VISIBLE);
        results.removeAllViews();

        OutboxItem it = new OutboxItem();
        it.kind = OutboxItem.IDENTIFY;
        it.clientRef = newRef();
        it.payload = new JSONObject();
        ApiClient.put(it.payload, "species", selectedCode(species));
        ApiClient.put(it.payload, "biometric_type", selectedCode(btype));
        ApiClient.put(it.payload, "location", ((EditText) v(R.id.location)).getText().toString().trim());
        ApiClient.put(it.payload, "captured_at", nowUtcIso());
        it.photos.add(photo.getAbsolutePath());
        itemId = LocalDb.get(this).add(it);

        state.setTextColor(Ui.INK);
        state.setText("Identifying… (this can take several seconds)");
        v(R.id.photo).setEnabled(false);
        scrollTo(state);
        syncNow(r -> {
            v(R.id.photo).setEnabled(true);
            OutboxItem done = LocalDb.get(this).get(itemId);
            if (done == null) return;
            scrollTo(state);
            if (OutboxItem.DONE.equals(done.status)) {
                state.setText("");
                try {
                    render(this, new JSONObject(done.result), results, true);
                } catch (Exception e) {
                    state.setText("Could not read the result: " + e.getMessage());
                }
            } else if (OutboxItem.FAILED.equals(done.status)) {
                state.setTextColor(getResources().getColor(R.color.bad, null));
                state.setText("Not identified: " + done.lastError);
            } else {
                state.setTextColor(getResources().getColor(R.color.warn, null));
                state.setText("Saved offline. It will be identified when the phone reaches the ABIS server ("
                        + (r.stoppedBecause != null ? r.stoppedBecause : "queued behind earlier items") + "). See Sync queue for the result.");
            }
        });
    }

    /** Results appear below the photo; bring them into view. */
    private void scrollTo(final View target) {
        final android.widget.ScrollView sv = v(R.id.scroll);
        sv.post(() -> sv.smoothScrollTo(0, target.getTop()));
    }

    @Override
    protected void onError(Exception e) {
        v(R.id.photo).setEnabled(true);
        super.onError(e);
    }

    // ---------- result rendering (also used by the sync queue screen) ----------

    static int colorFor(String result) {
        switch (result) {
            case "confirmed": return Ui.OK;
            case "uncertain": return Ui.WARN;
            case "unknown": return Ui.SERIOUS;
            default: return Ui.BAD;
        }
    }

    static void render(final BaseActivity a, JSONObject res, LinearLayout box, boolean actions) {
        box.removeAllViews();
        float dp = a.getResources().getDisplayMetrics().density;
        if (res.has("rejected")) {
            LinearLayout card = new LinearLayout(a);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding((int) (14 * dp), (int) (12 * dp), (int) (14 * dp), (int) (12 * dp));
            card.setBackground(Ui.card(a, Ui.PANEL, Ui.BAD));
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(-1, -2);
            clp.topMargin = (int) (10 * dp);
            TextView pill = text(a, "", Ui.INK, 13);
            pill.setPadding((int) (10 * dp), (int) (3 * dp), (int) (10 * dp), (int) (3 * dp));
            pill.setTypeface(null, android.graphics.Typeface.BOLD);
            Ui.pill(pill, "PHOTO NOT USABLE", Ui.BAD);
            card.addView(pill, new LinearLayout.LayoutParams(-2, -2));
            TextView why = text(a, res.optString("rejected"), Ui.INK, 16);
            why.setPadding(0, (int) (8 * dp), 0, 0);
            card.addView(why);
            card.addView(text(a, "Take another photo: sharp, well lit, the animal clearly visible.", Ui.MUTED, 13));
            box.addView(card, clp);
            return;
        }
        JSONArray list = res.optJSONArray("results");
        if (list == null || list.length() == 0) {
            box.addView(text(a, "No result.", Ui.MUTED, 14));
            return;
        }
        for (int i = 0; i < list.length(); i++) {
            final JSONObject x = list.optJSONObject(i);
            final String result = x.optString("result");
            LinearLayout card = new LinearLayout(a);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setPadding((int) (14 * dp), (int) (12 * dp), (int) (14 * dp), (int) (12 * dp));
            card.setBackground(Ui.card(a, Ui.PANEL, colorFor(result)));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
            lp.topMargin = (int) (10 * dp);
            card.setLayoutParams(lp);

            // Status (mockup "Identified"): round mark, word, similarity. Colour always comes with the word.
            int color = colorFor(result);
            LinearLayout top = new LinearLayout(a);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(android.view.Gravity.CENTER_VERTICAL);
            TextView mark = text(a, "confirmed".equals(result) ? "✓" : "uncertain".equals(result) ? "?" : "!", 0xFF04120E, 22);
            mark.setGravity(android.view.Gravity.CENTER);
            mark.setTypeface(null, android.graphics.Typeface.BOLD);
            android.graphics.drawable.GradientDrawable dot = new android.graphics.drawable.GradientDrawable();
            dot.setShape(android.graphics.drawable.GradientDrawable.OVAL);
            dot.setColor(color);
            mark.setBackground(dot);
            top.addView(mark, new LinearLayout.LayoutParams((int) (44 * dp), (int) (44 * dp)));
            LinearLayout head = new LinearLayout(a);
            head.setOrientation(LinearLayout.VERTICAL);
            head.setPadding((int) (12 * dp), 0, 0, 0);
            String word = "confirmed".equals(result) ? "Identified" : "uncertain".equals(result) ? "Possible match"
                    : "unknown".equals(result) ? "Unknown animal" : result.replace('_', ' ');
            TextView wordView = text(a, (list.length() > 1 ? "#" + (i + 1) + "  " : "") + word, color, 24);
            wordView.setTypeface(null, android.graphics.Typeface.BOLD);
            head.addView(wordView);
            String sim = x.isNull("similarity") ? "–" : String.format(Locale.US, "%.3f", x.optDouble("similarity"));
            head.addView(text(a, "Similarity " + sim + " · " + x.optString("biometric_type"), Ui.INK, 14));
            top.addView(head, new LinearLayout.LayoutParams(0, -2, 1));
            card.addView(top);

            final JSONObject animal = x.optJSONObject("animal");
            final JSONObject unknown = x.optJSONObject("unknown");
            String sp = x.isNull("species") ? join(x.optJSONArray("species_candidates")) : x.optString("species");
            // Matched animal: its enrolled reference photo beside its details, to compare with the new photo.
            LinearLayout body = new LinearLayout(a);
            body.setOrientation(LinearLayout.HORIZONTAL);
            body.setGravity(android.view.Gravity.TOP);
            LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(-1, -2);
            blp.topMargin = (int) (12 * dp);
            body.setLayoutParams(blp);
            if (animal != null && !animal.isNull("photo_id")) {
                ImageView ref = new ImageView(a);
                LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams((int) (96 * dp), (int) (96 * dp));
                rlp.rightMargin = (int) (12 * dp);
                ref.setLayoutParams(rlp);
                ref.setScaleType(ImageView.ScaleType.CENTER_CROP);
                ref.setBackground(Ui.card(a, Ui.PANEL, color));
                ref.setPadding((int) (2 * dp), (int) (2 * dp), (int) (2 * dp), (int) (2 * dp));
                ref.setClipToOutline(true);
                ref.setContentDescription("Enrolled photo of " + animal.optString("abis_id"));
                Thumbs.load(a, animal.optLong("photo_id"), ref);
                body.addView(ref);
            }
            LinearLayout col = new LinearLayout(a);
            col.setOrientation(LinearLayout.VERTICAL);
            if (animal != null) {
                info(a, col, "ID", animal.optString("abis_id"), Ui.ACCENT);
                if (!animal.isNull("name")) info(a, col, "Name", animal.optString("name"), Ui.INK);
                info(a, col, "Species", AnimalsActivity.cap(animal.optString("species")), Ui.INK);
                if (!animal.isNull("breed")) info(a, col, "Breed", animal.optString("breed"), Ui.INK);
                String sex = animal.optString("sex");
                if ("female".equals(sex) || "male".equals(sex)) info(a, col, "Sex", AnimalsActivity.cap(sex), Ui.INK);
                String age = AnimalsActivity.age(animal.isNull("date_of_birth") ? null : animal.optString("date_of_birth"));
                if (age != null) info(a, col, "Age", age, Ui.INK);
                col.addView(text(a, "Open profile ›", Ui.ACCENT, 14));
            } else if (unknown != null) {
                info(a, col, "Status", "Not registered", Ui.SERIOUS);
                info(a, col, "Temp ID", unknown.optString("temp_id"), Ui.ACCENT);
                info(a, col, "Seen", unknown.optInt("sightings") + " time(s)", Ui.INK);
                if (!sp.isEmpty()) info(a, col, "Species", AnimalsActivity.cap(sp), Ui.INK);
            }
            body.addView(col, new LinearLayout.LayoutParams(0, -2, 1));
            card.addView(body);
            if (animal != null) {
                body.setOnClickListener(v -> a.startActivity(new Intent(a, AnimalActivity.class).putExtra("id", animal.optLong("id"))));
            }
            if ("uncertain".equals(result)) {
                TextView note = text(a, "Not sure enough to name the animal automatically. Check the animal and confirm or correct.", Ui.WARN, 13);
                note.setPadding(0, (int) (8 * dp), 0, 0);
                card.addView(note);
            }
            candidates(a, card, x.optJSONArray("candidates"), animal == null ? 0 : animal.optLong("id"));

            if (actions && Session.can(a, "identify.verify")) {
                final long eventId = x.optLong("event_id");
                LinearLayout row = new LinearLayout(a);
                row.setOrientation(LinearLayout.HORIZONTAL);
                if (animal != null) {
                    Button ok = new Button(a);
                    ok.setText("Correct");
                    ok.setOnClickListener(v -> verify(a, eventId, true, null, card));
                    Button wrong = new Button(a, null, 0, R.style.SecondaryButton);
                    wrong.setText("Wrong animal");
                    wrong.setOnClickListener(v -> askActual(a, eventId, card));
                    LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(-2, -2);
                    gap.rightMargin = (int) (8 * dp);
                    gap.topMargin = (int) (8 * dp);
                    row.addView(ok, gap);
                    row.addView(wrong, gap);
                } else if (unknown != null) {
                    Button reg = new Button(a);
                    reg.setText("Register as new animal");
                    reg.setOnClickListener(v -> registerUnknown(a, unknown.optLong("id"), x.isNull("species") ? "" : x.optString("species"), card));
                    row.addView(reg);
                }
                card.addView(row);
            }
            box.addView(card);
        }
    }

    /** "Label:  value" line in the result card. */
    private static void info(android.content.Context c, LinearLayout col, String label, String value, int valueColor) {
        float dp = c.getResources().getDisplayMetrics().density;
        LinearLayout r = new LinearLayout(c);
        r.setPadding(0, 0, 0, (int) (4 * dp));
        r.addView(text(c, label, Ui.MUTED, 13), new LinearLayout.LayoutParams((int) (60 * dp), -2));
        TextView v = text(c, value, valueColor, 14);
        v.setTypeface(null, android.graphics.Typeface.BOLD);   // wraps rather than cutting an ID short
        r.addView(v, new LinearLayout.LayoutParams(0, -2, 1));
        col.addView(r);
    }

    /**
     * Closest enrolled animals for this photo (mockup "Match Results (Top 3)"), each with its photo and similarity,
     * so the user can compare when choosing Correct / Wrong animal. The matched one is highlighted.
     */
    private static void candidates(final BaseActivity a, LinearLayout card, JSONArray list, long matchedId) {
        if (list == null || list.length() == 0 || list.optJSONObject(0).isNull("abis_id")) return;
        float dp = a.getResources().getDisplayMetrics().density;
        TextView title = text(a, "Closest matches", Ui.INK, 16);
        title.setTypeface(null, android.graphics.Typeface.BOLD);
        title.setPadding(0, (int) (14 * dp), 0, (int) (2 * dp));
        card.addView(title);
        for (int k = 0; k < list.length() && k < 3; k++) {
            final JSONObject c = list.optJSONObject(k);
            if (c.isNull("abis_id")) continue;
            boolean matched = c.optLong("animal_id") == matchedId;
            LinearLayout row = new LinearLayout(a);
            row.setGravity(android.view.Gravity.CENTER_VERTICAL);
            row.setPadding((int) (6 * dp), (int) (6 * dp), (int) (8 * dp), (int) (6 * dp));
            row.setBackground(matched ? Ui.card(a, 0xFF0E3A24, Ui.OK) : Ui.card(a, 0xFF0A201B, Ui.LINE));
            LinearLayout.LayoutParams rlp = new LinearLayout.LayoutParams(-1, -2);
            rlp.topMargin = (int) (6 * dp);
            ImageView iv = new ImageView(a);
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            iv.setBackgroundResource(R.drawable.photo_bg);
            iv.setClipToOutline(true);
            Thumbs.load(a, c.isNull("photo_id") ? 0 : c.optLong("photo_id"), iv);
            row.addView(iv, new LinearLayout.LayoutParams((int) (48 * dp), (int) (40 * dp)));
            LinearLayout who = new LinearLayout(a);
            who.setOrientation(LinearLayout.VERTICAL);
            who.setPadding((int) (10 * dp), 0, (int) (6 * dp), 0);
            TextView name = text(a, (k + 1) + ". " + c.optString("abis_id"), Ui.INK, 14);
            name.setTypeface(null, android.graphics.Typeface.BOLD);   // may wrap in narrow dialogs; never cut
            who.addView(name);
            if (!c.isNull("name")) {
                TextView nm = text(a, c.optString("name"), Ui.MUTED, 12);
                nm.setSingleLine(true);
                nm.setEllipsize(android.text.TextUtils.TruncateAt.END);
                who.addView(nm);
            }
            row.addView(who, new LinearLayout.LayoutParams(0, -2, 1));
            TextView score = text(a, String.format(Locale.US, "%.3f", c.optDouble("similarity")), matched ? Ui.OK : Ui.INK, 13);
            score.setTypeface(null, android.graphics.Typeface.BOLD);
            score.setPadding((int) (9 * dp), (int) (2 * dp), (int) (9 * dp), (int) (2 * dp));
            score.setBackground(Ui.card(a, matched ? 0x332EE07A : 0xFF12302A, matched ? Ui.OK : Ui.LINE));
            row.addView(score);
            row.setOnClickListener(v -> a.startActivity(new Intent(a, AnimalActivity.class).putExtra("id", c.optLong("animal_id"))));
            card.addView(row, rlp);
        }
    }

    private static String join(JSONArray arr) {
        if (arr == null) return "";
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < arr.length(); i++) s.append(i > 0 ? " / " : "").append(arr.optString(i));
        return s.toString();
    }

    static TextView text(android.content.Context c, String s, int color, int sp) {
        TextView t = new TextView(c);
        t.setText(s);
        t.setTextColor(color);
        t.setTextSize(sp);
        return t;
    }

    private static void verify(final BaseActivity a, long eventId, boolean correct, Long animalId, final View card) {
        a.bg(() -> Session.api(a).verify(eventId, correct, animalId), r -> {
            String st = r.optString("verification_status").replace('_', ' ');
            // Replace the answer buttons (last row of the card) with what was recorded, so it stays visible.
            if (card instanceof LinearLayout) {
                LinearLayout c = (LinearLayout) card;
                if (c.getChildCount() > 0) c.removeViewAt(c.getChildCount() - 1);
                TextView done = text(a, "✓ Recorded: " + st, correct ? Ui.OK : Ui.WARN, 15);
                done.setPadding(0, (int) (10 * a.getResources().getDisplayMetrics().density), 0, 0);
                c.addView(done);
            }
            a.toast("Recorded: " + st);
        });
    }

    private static void askActual(final BaseActivity a, final long eventId, final View card) {
        final EditText input = new EditText(a);
        input.setHint("ABIS ID, e.g. CAT-2026-000012");
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS);
        new AlertDialog.Builder(a).setTitle("Which animal is it?")
                .setMessage("Enter its ABIS ID. Leave empty if it is an animal that is not registered.")
                .setView(input)
                .setPositiveButton("Save", (d, w) -> {
                    final String abis = input.getText().toString().trim().toUpperCase(Locale.US);
                    if (abis.isEmpty()) {
                        verify(a, eventId, false, null, card);
                        return;
                    }
                    a.bg(() -> {
                        List<JSONObject> local = LocalDb.get(a).searchAnimals(abis, 5);
                        for (JSONObject o : local) if (abis.equals(o.optString("abis_id"))) return o.getLong("id");
                        JSONArray rows = Session.api(a).animals(abis, 5).getJSONArray("rows");
                        for (int i = 0; i < rows.length(); i++) {
                            if (abis.equals(rows.getJSONObject(i).optString("abis_id"))) return rows.getJSONObject(i).getLong("id");
                        }
                        throw new Exception("No animal with ABIS ID " + abis);
                    }, id -> verify(a, eventId, false, id, card));
                })
                .setNegativeButton(android.R.string.cancel, null).show();
    }

    private static void registerUnknown(final BaseActivity a, final long unknownId, String speciesCode, final View card) {
        final LinearLayout form = new LinearLayout(a);
        form.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * a.getResources().getDisplayMetrics().density);
        form.setPadding(pad, 0, pad, 0);
        final Spinner sp = new Spinner(a);
        final EditText name = new EditText(a);
        name.setHint("Name (optional)");
        form.addView(sp);
        form.addView(name);
        List<String[]> species = LocalDb.get(a).species();
        String[] labels = new String[species.size()];
        final String[] codes = new String[species.size()];
        int sel = 0;
        for (int i = 0; i < species.size(); i++) {
            labels[i] = species.get(i)[1];
            codes[i] = species.get(i)[0];
            if (codes[i].equals(speciesCode)) sel = i;
        }
        android.widget.ArrayAdapter<String> ad = new android.widget.ArrayAdapter<>(a, android.R.layout.simple_spinner_dropdown_item, labels);
        sp.setAdapter(ad);
        sp.setSelection(sel);
        new AlertDialog.Builder(a).setTitle("Register new animal").setView(form)
                .setPositiveButton("Register", (d, w) -> a.bg(
                        () -> Session.api(a).registerUnknown(unknownId, codes[sp.getSelectedItemPosition()], name.getText().toString().trim()),
                        r -> {
                            card.setAlpha(0.5f);
                            a.alert("Registered", "New animal " + r.optString("abis_id")
                                    + ". Add 2 or more enrollment photos from its profile so it is recognised reliably.");
                        }))
                .setNegativeButton(android.R.string.cancel, null).show();
    }
}

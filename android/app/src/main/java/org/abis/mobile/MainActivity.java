package org.abis.mobile;

import android.app.AlertDialog;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.Locale;

/**
 * Home screen: connection state, herd counts, the latest identification with its photo,
 * recently seen animals, the main actions and the sync queue.
 * Counts and photos come from the last successful sync, so they still show offline.
 */
public class MainActivity extends BaseActivity {

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_main);
        if (getActionBar() != null) getActionBar().hide();   // the screen has its own header
        setupNav(R.id.nav_home);
        v(R.id.btn_identify).setOnClickListener(x -> startActivity(new Intent(this, IdentifyActivity.class)));
        v(R.id.btn_register).setOnClickListener(x -> startActivity(new Intent(this, RegisterActivity.class)));
        v(R.id.btn_animals).setOnClickListener(x -> startActivity(new Intent(this, AnimalsActivity.class)));
        v(R.id.btn_observation).setOnClickListener(x -> startActivity(new Intent(this, ObservationActivity.class)));
        v(R.id.btn_queue).setOnClickListener(x -> startActivity(new Intent(this, QueueActivity.class)));
        v(R.id.btn_reports).setOnClickListener(x -> startActivity(new Intent(this, ReportsActivity.class)));
        v(R.id.btn_settings).setOnClickListener(x -> startActivity(new Intent(this, SettingsActivity.class)));
        v(R.id.btn_retry).setOnClickListener(x -> sync(true));
        v(R.id.btn_logout).setOnClickListener(x -> logout());

        // Actions this user's role cannot perform are disabled.
        v(R.id.btn_identify).setEnabled(Session.can(this, "identify.run"));
        v(R.id.btn_register).setEnabled(Session.can(this, "animals.write"));
        v(R.id.btn_observation).setEnabled(Session.can(this, "animals.write"));
    }

    @Override
    protected void onResume() {
        super.onResume();
        JSONObject u = Session.user(this);
        int h = Calendar.getInstance().get(Calendar.HOUR_OF_DAY);
        String greet = h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
        ((TextView) v(R.id.who)).setText("Smart animal identification\n" + greet + ", " + u.optString("full_name", u.optString("username")));
        showQueue();
        showDashboard();
        showConnection(null, null);
        sync(false);   // try quietly whenever the home screen is shown
    }

    // ---------- connection ----------

    /** online: null = checking, TRUE = reached the server, FALSE = could not. */
    private void showConnection(Boolean online, String reason) {
        LinearLayout card = v(R.id.conn_card);
        ImageView icon = v(R.id.conn_icon);
        TextView title = v(R.id.conn_title);
        TextView detail = v(R.id.server_state);
        TextView chip = v(R.id.conn_chip);
        String url = Session.serverUrl(this);
        String last = LocalDb.get(this).meta("last_sync");
        int pending = LocalDb.get(this).pendingCount();
        chip.setCompoundDrawableTintList(ColorStateList.valueOf(online == null ? Ui.MUTED : online ? Ui.OK : Ui.WARN));
        if (online == null) {
            card.setBackgroundResource(R.drawable.card);
            icon.setImageTintList(ColorStateList.valueOf(Ui.MUTED));
            title.setText("Checking connection…");
            chip.setBackgroundResource(R.drawable.chip_ok);
            chip.setTextColor(Ui.MUTED);
            chip.setText("Checking…");
            detail.setText(host(url));
            v(R.id.btn_retry).setVisibility(View.GONE);
        } else if (online) {
            card.setBackgroundResource(R.drawable.card_ok);
            icon.setImageTintList(ColorStateList.valueOf(Ui.OK));
            title.setText("Connected · local network");
            chip.setBackgroundResource(R.drawable.chip_ok);
            chip.setTextColor(Ui.OK);
            chip.setText("Online · local network");
            detail.setText("ABIS server " + host(url) + (last != null ? "\nLast sync " + last : ""));
            v(R.id.btn_retry).setVisibility(View.GONE);
        } else {
            card.setBackgroundResource(R.drawable.card_warn);
            icon.setImageTintList(ColorStateList.valueOf(Ui.WARN));
            title.setText("Working offline");
            chip.setBackgroundResource(R.drawable.chip_warn);
            chip.setTextColor(Ui.WARN);
            chip.setText("Offline · saving on phone");
            StringBuilder d = new StringBuilder("Can't reach the server at ").append(host(url)).append(". ");
            d.append(pending > 0 ? pending + " item(s) saved on this phone; they are sent automatically."
                    : "New records are saved on this phone and sent later.");
            if (isLoopback(url)) {
                d.append("\n\n").append(host(url)).append(" is this phone itself. Sign out and enter the farm PC's address,"
                        + " e.g. http://192.168.1.10:8420.");
            }
            if (last != null) d.append("\n\nFigures below are from the last sync, ").append(last).append('.');
            // The usual "cannot connect" reason repeats the text above; show only other problems.
            if (reason != null && !reason.startsWith("Cannot reach")) d.append("\n(").append(reason).append(')');
            detail.setText(d.toString());
            v(R.id.btn_retry).setVisibility(View.VISIBLE);
        }
    }

    private static String host(String url) {
        try {
            Uri u = Uri.parse(url);
            return u.getHost() + (u.getPort() > 0 ? ":" + u.getPort() : "");
        } catch (Exception e) {
            return url;
        }
    }

    private static boolean isLoopback(String url) {
        String h = Uri.parse(url).getHost();
        return h != null && (h.equals("127.0.0.1") || h.equalsIgnoreCase("localhost"));
    }

    // ---------- herd counts and photos ----------

    private void showDashboard() {
        String raw = LocalDb.get(this).meta("dashboard");
        if (raw == null) return;
        JSONObject d;
        try {
            d = new JSONObject(raw);
        } catch (Exception e) {
            return;
        }
        ((TextView) v(R.id.stat_reg)).setText(String.valueOf(d.optInt("registered_animals")));
        ((TextView) v(R.id.stat_enr)).setText(String.valueOf(d.optInt("enrolled_animals")));
        ((TextView) v(R.id.stat_today)).setText(String.valueOf(d.optInt("identifications_today")));
        ((TextView) v(R.id.stat_unk)).setText(String.valueOf(d.optInt("open_unknowns")));
        ((TextView) v(R.id.stats_note)).setText(d.has("fetched_at") ? "From the ABIS server, as of " + d.optString("fetched_at") : "");

        JSONArray ev = d.optJSONArray("recent_events");
        if (ev == null || ev.length() == 0) return;
        final JSONObject e = ev.optJSONObject(0);
        v(R.id.latest_card).setVisibility(View.VISIBLE);
        ImageView photo = v(R.id.latest_photo);
        photo.setClipToOutline(true);
        Thumbs.load(this, e.optLong("image_id"), photo);
        ((TextView) v(R.id.latest_title)).setText(label(e) + (e.isNull("animal_name") ? "" : " · " + e.optString("animal_name")));
        Ui.pill(v(R.id.latest_result), e.optString("result").replace('_', ' '), IdentifyActivity.colorFor(e.optString("result")));
        String species = e.isNull("species") ? "species not determined" : e.optString("species");
        ((TextView) v(R.id.latest_meta)).setText((e.isNull("similarity") ? "" : String.format(Locale.US, "Similarity %.3f · ", e.optDouble("similarity")))
                + species + " · " + time(e) + (e.isNull("camera") ? "" : " · " + e.optString("camera")));
        v(R.id.latest_card).setOnClickListener(x -> open(e));

        LinearLayout strip = v(R.id.recent_strip);
        strip.removeAllViews();
        float dp = getResources().getDisplayMetrics().density;
        int shown = 0;
        for (int i = 1; i < ev.length() && shown < 10; i++) {
            final JSONObject x = ev.optJSONObject(i);
            if ("rejected_image".equals(x.optString("result"))) continue;
            LinearLayout cell = new LinearLayout(this);
            cell.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams((int) (128 * dp), -2);
            lp.rightMargin = (int) (10 * dp);
            ImageView iv = new ImageView(this);
            iv.setLayoutParams(new LinearLayout.LayoutParams(-1, (int) (96 * dp)));
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            iv.setBackgroundResource(R.drawable.photo_bg);
            iv.setClipToOutline(true);
            Thumbs.load(this, x.optLong("image_id"), iv);
            TextView name = IdentifyActivity.text(this, label(x), Ui.INK, 13);
            name.setSingleLine(true);
            name.setPadding(0, (int) (6 * dp), 0, 0);
            TextView sub = IdentifyActivity.text(this, x.optString("result").replace('_', ' ') + " · " + time(x),
                    IdentifyActivity.colorFor(x.optString("result")), 11);
            cell.addView(iv);
            cell.addView(name);
            cell.addView(sub);
            cell.setOnClickListener(y -> open(x));
            strip.addView(cell, lp);
            shown++;
        }
        v(R.id.recent_card).setVisibility(shown > 0 ? View.VISIBLE : View.GONE);
    }

    private static String label(JSONObject e) {
        if (!e.isNull("abis_id")) return e.optString("abis_id");
        if (!e.isNull("temp_id")) return e.optString("temp_id");
        return "rejected_image".equals(e.optString("result")) ? "Photo not usable" : "Unknown animal";
    }

    /** "HH:mm UTC" from the server's "YYYY-MM-DD HH:MM:SS" (UTC). */
    private static String time(JSONObject e) {
        String t = e.optString("created_at");
        return t.length() >= 16 ? t.substring(11, 16) + " UTC" : t;
    }

    private void open(JSONObject e) {
        if (!e.isNull("animal_id")) startActivity(new Intent(this, AnimalActivity.class).putExtra("id", e.optLong("animal_id")));
    }

    // ---------- sync ----------

    private void showQueue() {
        int n = LocalDb.get(this).pendingCount();
        ((TextView) v(R.id.queue_state)).setText(n == 0 ? "Nothing waiting to sync" : n + " item(s) waiting to sync");
    }

    private void sync(final boolean manual) {
        v(R.id.btn_retry).setEnabled(false);
        syncNow(r -> {
            v(R.id.btn_retry).setEnabled(true);
            showQueue();
            showConnection(r.stoppedBecause == null, r.stoppedBecause);
            if (r.stoppedBecause == null) showDashboard();
            // Automatic syncs stay quiet unless the server refused something the user should redo.
            if (manual || r.failed > 0 || r.photosRejected > 0) toast(r.summary());
        });
    }

    @Override
    protected void onError(Exception e) {
        v(R.id.btn_retry).setEnabled(true);
        showConnection(false, e.getMessage());
    }

    private void logout() {
        confirmLogout();
    }
}

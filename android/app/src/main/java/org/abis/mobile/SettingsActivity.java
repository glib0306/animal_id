package org.abis.mobile;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * System Settings: the server this phone works with, the signed-in user, sync state and versions.
 * Everything shown is read from the phone or from the last server sync; the app has no other settings to change
 * (the server address is set at sign-in).
 */
public class SettingsActivity extends BaseActivity {

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_settings);
        setupNav(R.id.nav_settings);
        header("System Settings", "This phone, its server connection and sync");
        v(R.id.t_sync).setOnClickListener(x -> {
            v(R.id.t_sync).setEnabled(false);
            syncNow(r -> {
                v(R.id.t_sync).setEnabled(true);
                toast(r.summary());
                render();
            });
        });
        v(R.id.t_queue).setOnClickListener(x -> startActivity(new Intent(this, QueueActivity.class)));
        v(R.id.t_reports).setOnClickListener(x -> startActivity(new Intent(this, ReportsActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)));
        v(R.id.t_logout).setOnClickListener(x -> confirmLogout());
    }

    @Override
    protected void onResume() {
        super.onResume();
        render();
    }

    @Override
    protected void onError(Exception e) {
        v(R.id.t_sync).setEnabled(true);
        toast("Server not reachable: " + e.getMessage());
    }

    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    private void render() {
        String version = appVersion();
        ((TextView) v(R.id.version_badge)).setText("v" + version + " (local network)");
        LocalDb db = LocalDb.get(this);
        JSONObject u = Session.user(this);

        LinearLayout g = v(R.id.general);
        g.removeAllViews();
        row(g, "Server address", Session.serverUrl(this), Ui.ACCENT, false);
        row(g, "Signed in as", u.optString("full_name", u.optString("username")) + " (" + u.optString("username") + ")", Ui.INK, true);
        row(g, "Role", AnimalsActivity.cap(u.optString("role", "–")), Ui.INK, true);
        row(g, "Offline mode", "Always on (saved on phone)", Ui.OK, true);
        row(g, "Internet", "Not used (farm network only)", Ui.INK, true);

        LinearLayout s = v(R.id.sync_box);
        s.removeAllViews();
        int pending = db.pendingCount();
        String last = db.meta("last_sync");
        row(s, "Last sync", last == null ? "Never" : last, last == null ? Ui.WARN : Ui.OK, false);
        row(s, "Waiting to send", pending == 0 ? "Nothing" : pending + " item(s)", pending == 0 ? Ui.OK : Ui.WARN, true);
        row(s, "Animals on this phone", String.valueOf(db.searchAnimals("", 100000).size()) + " (for offline search)", Ui.INK, true);

        LinearLayout sys = v(R.id.system);
        sys.removeAllViews();
        row(sys, "Device", "Android " + Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")", Ui.INK, false);
        row(sys, "Database", "SQLite (on this phone)", Ui.INK, true);
        String ai = "Runs on the ABIS server";
        int aiColor = Ui.INK;
        try {
            String raw = db.meta("dashboard");
            JSONObject engine = raw == null ? null : new JSONObject(raw).optJSONObject("ai_engine");
            if (engine != null) {
                String st = engine.optString("status");
                ai += "ready".equals(st) ? " · ready" : " · " + st.replace('_', ' ');
                if (!engine.isNull("embedder_version")) ai += "\nModel " + engine.optString("embedder_version");
                aiColor = "ready".equals(st) ? Ui.OK : Ui.WARN;
            }
        } catch (Exception ignored) {
            // keep the plain text
        }
        row(sys, "AI engine", ai, aiColor, true);
        row(sys, "App version", version, Ui.INK, true);
    }

    /** Label on the left, value on the right; a thin line above every row but the first. */
    private void row(LinearLayout box, String label, String value, int valueColor, boolean divider) {
        float dp = getResources().getDisplayMetrics().density;
        LinearLayout r = new LinearLayout(this);
        r.setGravity(Gravity.CENTER_VERTICAL);
        r.setPadding(0, (int) (10 * dp), 0, (int) (10 * dp));
        if (divider) {
            View line = new View(this);
            line.setBackgroundColor(Ui.LINE);
            box.addView(line, new LinearLayout.LayoutParams(-1, Math.max(1, (int) dp)));
        }
        TextView l = IdentifyActivity.text(this, label, Ui.INK, 15);
        r.addView(l, new LinearLayout.LayoutParams(0, -2, 1));
        TextView vv = IdentifyActivity.text(this, value, valueColor, 14);
        vv.setGravity(Gravity.END);
        r.addView(vv, new LinearLayout.LayoutParams(0, -2, 1.4f));
        box.addView(r);
    }
}

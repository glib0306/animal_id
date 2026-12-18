package org.abis.mobile;

import android.app.AlertDialog;
import android.os.Bundle;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;

/** Everything recorded on this phone and its sync state; shows results of identifications done offline. */
public class QueueActivity extends BaseActivity {
    private final List<OutboxItem> items = new ArrayList<>();
    private ArrayAdapter<OutboxItem> adapter;
    private final DateFormat df = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT);

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_queue);
        setupNav(R.id.nav_settings);
        header("Synchronization", "Records sent between this phone and the ABIS server (local network only)");
        adapter = new ArrayAdapter<OutboxItem>(this, 0, new ArrayList<>()) {
            @Override
            public android.view.View getView(int pos, android.view.View row, android.view.ViewGroup parent) {
                return card(getItem(pos));
            }
        };
        ListView list = v(R.id.list);
        list.setAdapter(adapter);
        list.setOnItemClickListener((p, vw, pos, id) -> open(items.get(pos)));
        v(R.id.sync).setOnClickListener(x -> {
            v(R.id.sync).setEnabled(false);
            syncNow(r -> {
                v(R.id.sync).setEnabled(true);
                toast(r.summary());
                refresh();
            });
        });
        refresh();
    }

    @Override
    protected void onError(Exception e) {
        v(R.id.sync).setEnabled(true);
        super.onError(e);
        refresh();
    }

    private void refresh() {
        LocalDb db = LocalDb.get(this);
        items.clear();
        items.addAll(db.recent(200));
        adapter.clear();
        adapter.addAll(items);
        ((TextView) v(R.id.summary)).setText(db.pendingCount() + " waiting · " + items.size() + " recent");
    }

    /** One entry: status badge and time, what it is, and the result or last error. */
    private android.view.View card(OutboxItem it) {
        float dp = getResources().getDisplayMetrics().density;
        boolean done = OutboxItem.DONE.equals(it.status), failed = OutboxItem.FAILED.equals(it.status);
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setPadding((int) (14 * dp), (int) (12 * dp), (int) (14 * dp), (int) (12 * dp));
        c.setBackgroundResource(R.drawable.card);
        LinearLayout top = new LinearLayout(this);
        top.setGravity(android.view.Gravity.CENTER_VERTICAL);
        TextView pill = IdentifyActivity.text(this, "", Ui.INK, 12);
        pill.setPadding((int) (9 * dp), (int) (2 * dp), (int) (9 * dp), (int) (2 * dp));
        pill.setTypeface(null, android.graphics.Typeface.BOLD);
        Ui.pill(pill, done ? "✓ Sent" : failed ? "✗ Refused" : "… Waiting", done ? Ui.OK : failed ? Ui.BAD : Ui.WARN);
        top.addView(pill, new LinearLayout.LayoutParams(-2, -2));
        TextView when = IdentifyActivity.text(this, df.format(new Date(it.createdAt)), Ui.MUTED, 13);
        when.setGravity(android.view.Gravity.END);
        top.addView(when, new LinearLayout.LayoutParams(0, -2, 1));
        c.addView(top);
        TextView what = IdentifyActivity.text(this, it.describe(), Ui.INK, 15);
        what.setTypeface(null, android.graphics.Typeface.BOLD);
        what.setPadding(0, (int) (8 * dp), 0, 0);
        c.addView(what);
        String extra = "";
        if (OutboxItem.IDENTIFY.equals(it.kind) && it.result != null) extra = identifySummary(it.result);
        if (!done && it.lastError != null) extra += (extra.isEmpty() ? "" : "\n") + it.lastError;
        if (!extra.isEmpty()) c.addView(IdentifyActivity.text(this, extra, failed ? Ui.BAD : Ui.MUTED, 13));
        return c;
    }

    private static String identifySummary(String json) {
        try {
            JSONObject r = new JSONObject(json);
            if (r.has("rejected")) return "photo not usable";
            JSONArray l = r.getJSONArray("results");
            StringBuilder s = new StringBuilder();
            for (int i = 0; i < l.length(); i++) {
                JSONObject x = l.getJSONObject(i);
                JSONObject a = x.optJSONObject("animal");
                JSONObject u = x.optJSONObject("unknown");
                if (i > 0) s.append(", ");
                s.append(x.optString("result")).append(a != null ? " " + a.optString("abis_id") : u != null ? " " + u.optString("temp_id") : "");
            }
            return s.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private void open(final OutboxItem it) {
        AlertDialog.Builder b = new AlertDialog.Builder(this).setTitle(it.describe());
        if (OutboxItem.IDENTIFY.equals(it.kind) && it.result != null) {
            LinearLayout box = new LinearLayout(this);
            box.setOrientation(LinearLayout.VERTICAL);
            int pad = (int) (16 * getResources().getDisplayMetrics().density);
            box.setPadding(pad, 0, pad, 0);
            try {
                IdentifyActivity.render(this, new JSONObject(it.result), box, true);
            } catch (Exception e) {
                box.addView(IdentifyActivity.text(this, e.getMessage(), Ui.BAD, 14));
            }
            ScrollView sv = new ScrollView(this);
            sv.addView(box);
            b.setView(sv);
        } else {
            b.setMessage(detail(it));
        }
        if (!OutboxItem.DONE.equals(it.status)) {
            b.setNegativeButton("Delete", (d, w) -> new AlertDialog.Builder(this)
                    .setMessage("Delete this item and its photos from the phone? It has not reached the server.")
                    .setPositiveButton("Delete", (d2, w2) -> { LocalDb.get(this).delete(it); refresh(); })
                    .setNegativeButton(android.R.string.cancel, null).show());
        }
        if (OutboxItem.FAILED.equals(it.status)) {
            b.setNeutralButton("Try again", (d, w) -> {
                it.status = OutboxItem.PENDING;
                LocalDb.get(this).update(it);
                refresh();
            });
        }
        b.setPositiveButton(android.R.string.ok, null).show();
    }

    private static String detail(OutboxItem it) {
        StringBuilder s = new StringBuilder();
        s.append("Status: ").append(it.status).append(" (attempts: ").append(it.attempts).append(")\n");
        if (it.lastError != null) s.append("Last error: ").append(it.lastError).append("\n");
        if (it.serverLabel != null) s.append("ABIS ID: ").append(it.serverLabel).append("\n");
        if (OutboxItem.ENROLL.equals(it.kind) && it.result != null) {
            try {
                JSONObject r = new JSONObject(it.result);
                s.append(r.optInt("accepted")).append(" accepted, ").append(r.optInt("rejected")).append(" rejected · enrollment ")
                        .append(r.optString("enrollment_status").replace('_', ' ')).append("\n");
                JSONArray rs = r.optJSONArray("results");
                for (int i = 0; rs != null && i < rs.length(); i++) {
                    JSONObject x = rs.getJSONObject(i);
                    if (!"accepted".equals(x.optString("status"))) s.append("• ").append(x.optString("reason")).append("\n");
                }
            } catch (Exception ignored) { }
        }
        if (!OutboxItem.DONE.equals(it.status)) s.append(it.photos.size()).append(" photo(s) stored on the phone");
        return s.toString().trim();
    }
}

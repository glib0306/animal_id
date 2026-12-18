package org.abis.mobile;

import android.content.Intent;
import android.os.Bundle;
import android.widget.EditText;

import org.json.JSONObject;

import java.util.Locale;

/** Record a manual observation of a registered animal (SRS 3.1B, 4.13). Works offline. */
public class ObservationActivity extends BaseActivity {
    private static final int REQ_PICK = 7001;
    private EditText abisId;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (isFinishing()) return;
        setContentView(R.layout.activity_observation);
        header("Record Observation", "Where and when an animal was seen");
        abisId = v(R.id.abis_id);
        String pre = getIntent().getStringExtra("abis_id");
        if (pre != null) abisId.setText(pre);
        v(R.id.choose).setOnClickListener(x ->
                startActivityForResult(new Intent(this, AnimalsActivity.class).putExtra("pick", true), REQ_PICK));
        v(R.id.save).setOnClickListener(x -> save());
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        super.onActivityResult(req, result, data);
        if (req == REQ_PICK && result == RESULT_OK && data != null) abisId.setText(data.getStringExtra("abis_id"));
    }

    private void save() {
        String id = abisId.getText().toString().trim().toUpperCase(Locale.US);
        if (!id.matches("[A-Z]{3}-\\d{4}-\\d{6}")) {
            abisId.setError("Enter an ABIS ID like CAT-2026-000001, or tap Choose.");
            return;
        }
        OutboxItem it = new OutboxItem();
        it.kind = OutboxItem.OBSERVATION;
        it.clientRef = newRef();
        it.payload = new JSONObject();
        ApiClient.put(it.payload, "animal_id", id);
        ApiClient.put(it.payload, "animal_label", id);
        ApiClient.put(it.payload, "location", ((EditText) v(R.id.location)).getText().toString().trim());
        ApiClient.put(it.payload, "notes", ((EditText) v(R.id.notes)).getText().toString().trim());
        ApiClient.put(it.payload, "observed_at", nowUtcIso());
        final long itemId = LocalDb.get(this).add(it);
        v(R.id.save).setEnabled(false);
        syncNow(r -> {
            OutboxItem done = LocalDb.get(this).get(itemId);
            if (done != null && OutboxItem.FAILED.equals(done.status)) {
                v(R.id.save).setEnabled(true);
                alert("Not saved", done.lastError + "\n\nCheck the ABIS ID.");
                LocalDb.get(this).delete(done);
                return;
            }
            toast(done != null && OutboxItem.DONE.equals(done.status) ? "Observation saved." : "Saved on the phone. It will be sent at the next sync.");
            finish();
        });
    }

    @Override
    protected void onError(Exception e) {
        toast("Saved on the phone. It will be sent at the next sync.");
        finish();
    }
}

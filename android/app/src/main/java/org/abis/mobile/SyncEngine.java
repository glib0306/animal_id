package org.abis.mobile;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * Sends queued work to the ABIS server in order (SRS 3.1B: store locally, transfer over local Wi-Fi).
 *
 * - Every item carries a client_ref, so a retry after a dropped connection is not duplicated by the server.
 * - Transient problems (server unreachable, 5xx) stop the run and leave items pending.
 * - Permanent refusals (4xx) mark only that item FAILED, with the server's message.
 * - 401 stops the run: the user must sign in again.
 * - Enrollment and observations for an animal registered offline wait until that animal exists on the server.
 */
public class SyncEngine {
    private static final Object LOCK = new Object();

    public static class Result {
        public int sent;
        public int failed;
        public int waiting;
        public int photosRejected;      // enrollment photos the server refused (blurred, duplicate, ...)
        public boolean authRequired;
        public String stoppedBecause;   // non-null when the server could not be reached

        public String summary() {
            if (authRequired) return "Sign in again to sync.";
            StringBuilder s = new StringBuilder();
            s.append(sent).append(" sent");
            if (failed > 0) s.append(", ").append(failed).append(" refused by server");
            if (photosRejected > 0) s.append(", ").append(photosRejected).append(" enrollment photo(s) rejected (see Sync queue)");
            if (waiting > 0) s.append(", ").append(waiting).append(" still queued");
            if (stoppedBecause != null) s.append(". ").append(stoppedBecause);
            return s.toString();
        }
    }

    private final ApiClient api;
    private final OutboxStore store;

    public SyncEngine(ApiClient api, OutboxStore store) {
        this.api = api;
        this.store = store;
    }

    public Result runOnce() {
        synchronized (LOCK) {
            Result r = new Result();
            List<OutboxItem> items = store.pending();
            for (int i = 0; i < items.size(); i++) {
                OutboxItem it = items.get(i);
                try {
                    if (send(it)) {
                        if (OutboxItem.ENROLL.equals(it.kind)) r.photosRejected += new JSONObject(it.result).optInt("rejected");
                        it.status = OutboxItem.DONE;
                        it.lastError = null;
                        store.update(it);
                        deletePhotos(it);
                        r.sent++;
                    } else {
                        r.waiting++;   // depends on an item that is not on the server yet
                    }
                } catch (ApiException e) {
                    it.attempts++;
                    it.lastError = e.getMessage();
                    if (e.isAuth()) {
                        store.update(it);
                        r.authRequired = true;
                        r.waiting += items.size() - i;
                        return r;
                    }
                    if (e.isTransient()) {
                        store.update(it);
                        r.stoppedBecause = e.getMessage();
                        r.waiting += items.size() - i;
                        return r;
                    }
                    it.status = OutboxItem.FAILED;
                    store.update(it);
                    r.failed++;
                } catch (Exception e) {   // local problem, e.g. photo file missing
                    it.attempts++;
                    it.lastError = e.getMessage();
                    it.status = OutboxItem.FAILED;
                    store.update(it);
                    r.failed++;
                }
            }
            return r;
        }
    }

    /** @return true when sent, false when it must wait for another item. */
    private boolean send(OutboxItem it) throws Exception {
        JSONObject p = it.payload;
        switch (it.kind) {
            case OutboxItem.ANIMAL: {
                JSONObject body = new JSONObject(p.toString());
                body.put("client_ref", it.clientRef);
                JSONObject a = api.createAnimal(body);
                it.serverId = a.getLong("id");
                it.serverLabel = a.getString("abis_id");
                it.result = a.toString();
                return true;
            }
            case OutboxItem.ENROLL: {
                long animalId = p.optLong("animal_id", 0);
                if (animalId == 0) {
                    OutboxItem parent = parent(it);
                    if (parent == null) return false;
                    animalId = parent.serverId;
                }
                List<File> files = files(it);
                JSONObject res = api.enroll(animalId, p.optString("biometric_type", "body"), p.optString("view", "other"),
                        files.toArray(new File[0]));
                it.result = res.toString();
                return true;
            }
            case OutboxItem.IDENTIFY: {
                List<File> files = files(it);
                JSONObject res = api.identify(files.get(0), p.optString("species", null), p.optString("biometric_type", "body"),
                        p.optString("location", null), p.optString("captured_at", null), it.clientRef);
                it.result = res.toString();
                return true;
            }
            case OutboxItem.OBSERVATION: {
                JSONObject body = new JSONObject(p.toString());
                String animal = p.optString("animal_id", "");
                if (animal.isEmpty()) {
                    OutboxItem parent = parent(it);
                    if (parent == null) return false;
                    body.put("animal_id", parent.serverLabel);
                }
                body.put("client_ref", it.clientRef);
                body.remove("animal_ref");
                body.remove("animal_label");
                it.result = api.createObservation(body).toString();
                return true;
            }
            default:
                throw new IllegalStateException("Unknown queue item type " + it.kind);
        }
    }

    /** The queued registration this item depends on; null while it is not on the server yet. */
    private OutboxItem parent(OutboxItem it) {
        OutboxItem parent = store.byClientRef(it.payload.optString("animal_ref", ""));
        if (parent == null) throw new IllegalStateException("The animal registration for this item was deleted.");
        if (OutboxItem.FAILED.equals(parent.status)) {
            throw new IllegalStateException("The animal registration was refused: " + parent.lastError);
        }
        return OutboxItem.DONE.equals(parent.status) ? parent : null;
    }

    private static List<File> files(OutboxItem it) {
        List<File> out = new ArrayList<>();
        for (String path : it.photos) {
            File f = new File(path);
            if (!f.isFile()) throw new IllegalStateException("Photo file is missing: " + f.getName());
            out.add(f);
        }
        if (out.isEmpty()) throw new IllegalStateException("No photo attached.");
        return out;
    }

    static void deletePhotos(OutboxItem it) {
        for (String path : it.photos) {
            //noinspection ResultOfMethodCallIgnored
            new File(path).delete();
        }
    }
}

package org.abis.mobile;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** On-device storage: the sync outbox plus offline caches of species and animals. */
public class LocalDb extends SQLiteOpenHelper implements OutboxStore {
    private static LocalDb instance;

    public static synchronized LocalDb get(Context c) {
        if (instance == null) instance = new LocalDb(c.getApplicationContext());
        return instance;
    }

    private LocalDb(Context c) {
        super(c, "abis_mobile.db", null, 2);   // 2: animals.photo_id, date_of_birth
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, client_ref TEXT NOT NULL UNIQUE,"
                + " payload TEXT NOT NULL, photos TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,"
                + " last_error TEXT, result TEXT, server_id INTEGER, server_label TEXT, created_at INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE species (code TEXT PRIMARY KEY, name TEXT NOT NULL, primary_biometric TEXT, secondary_biometric TEXT)");
        db.execSQL("CREATE TABLE animals (id INTEGER PRIMARY KEY, abis_id TEXT NOT NULL UNIQUE, name TEXT, species TEXT, breed TEXT,"
                + " sex TEXT, rfid TEXT, ear_tag TEXT, status TEXT, enrollment_status TEXT, photo_id INTEGER, date_of_birth TEXT)");
        db.execSQL("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldV, int newV) {
        if (oldV < 2) {
            db.execSQL("ALTER TABLE animals ADD COLUMN photo_id INTEGER");   // best enrollment photo, for lists
            db.execSQL("ALTER TABLE animals ADD COLUMN date_of_birth TEXT");
        }
    }

    // ---------- outbox ----------

    @Override
    public synchronized long add(OutboxItem it) {
        it.createdAt = System.currentTimeMillis();
        it.id = getWritableDatabase().insertOrThrow("outbox", null, values(it));
        return it.id;
    }

    @Override
    public synchronized List<OutboxItem> pending() {
        return query("status = ?", new String[]{OutboxItem.PENDING});
    }

    public synchronized List<OutboxItem> recent(int limit) {
        List<OutboxItem> all = query(null, null);
        List<OutboxItem> out = new ArrayList<>();
        for (int i = all.size() - 1; i >= 0 && out.size() < limit; i--) out.add(all.get(i));
        return out;
    }

    public synchronized int pendingCount() {
        try (Cursor c = getReadableDatabase().rawQuery("SELECT COUNT(*) FROM outbox WHERE status = 'pending'", null)) {
            return c.moveToFirst() ? c.getInt(0) : 0;
        }
    }

    @Override
    public synchronized OutboxItem get(long id) {
        List<OutboxItem> l = query("id = ?", new String[]{String.valueOf(id)});
        return l.isEmpty() ? null : l.get(0);
    }

    @Override
    public synchronized OutboxItem byClientRef(String ref) {
        List<OutboxItem> l = query("client_ref = ?", new String[]{ref});
        return l.isEmpty() ? null : l.get(0);
    }

    @Override
    public synchronized void update(OutboxItem it) {
        getWritableDatabase().update("outbox", values(it), "id = ?", new String[]{String.valueOf(it.id)});
    }

    public synchronized void delete(OutboxItem it) {
        SyncEngine.deletePhotos(it);
        getWritableDatabase().delete("outbox", "id = ?", new String[]{String.valueOf(it.id)});
    }

    /** Drops finished items older than the given age (their photos are already deleted). */
    public synchronized void pruneDone(long olderThanMs) {
        if (pendingCount() > 0) return; // pending items may still reference a finished registration
        getWritableDatabase().delete("outbox", "status = 'done' AND created_at < ?",
                new String[]{String.valueOf(System.currentTimeMillis() - olderThanMs)});
    }

    private ContentValues values(OutboxItem it) {
        ContentValues v = new ContentValues();
        v.put("kind", it.kind);
        v.put("client_ref", it.clientRef);
        v.put("payload", it.payload.toString());
        v.put("photos", new JSONArray(it.photos).toString());
        v.put("status", it.status);
        v.put("attempts", it.attempts);
        v.put("last_error", it.lastError);
        v.put("result", it.result);
        v.put("server_id", it.serverId);
        v.put("server_label", it.serverLabel);
        v.put("created_at", it.createdAt);
        return v;
    }

    private List<OutboxItem> query(String where, String[] args) {
        List<OutboxItem> out = new ArrayList<>();
        try (Cursor c = getReadableDatabase().query("outbox", null, where, args, null, null, "id")) {
            while (c.moveToNext()) {
                OutboxItem it = new OutboxItem();
                it.id = c.getLong(c.getColumnIndexOrThrow("id"));
                it.kind = c.getString(c.getColumnIndexOrThrow("kind"));
                it.clientRef = c.getString(c.getColumnIndexOrThrow("client_ref"));
                it.status = c.getString(c.getColumnIndexOrThrow("status"));
                it.attempts = c.getInt(c.getColumnIndexOrThrow("attempts"));
                it.lastError = c.getString(c.getColumnIndexOrThrow("last_error"));
                it.result = c.getString(c.getColumnIndexOrThrow("result"));
                it.serverId = c.getLong(c.getColumnIndexOrThrow("server_id"));
                it.serverLabel = c.getString(c.getColumnIndexOrThrow("server_label"));
                it.createdAt = c.getLong(c.getColumnIndexOrThrow("created_at"));
                try {
                    it.payload = new JSONObject(c.getString(c.getColumnIndexOrThrow("payload")));
                    JSONArray ph = new JSONArray(c.getString(c.getColumnIndexOrThrow("photos")));
                    for (int i = 0; i < ph.length(); i++) it.photos.add(ph.getString(i));
                } catch (JSONException e) {
                    it.payload = new JSONObject();
                }
                out.add(it);
            }
        }
        return out;
    }

    // ---------- caches for offline use ----------

    public synchronized void replaceSpecies(JSONArray arr) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            db.delete("species", null, null);
            for (int i = 0; i < arr.length(); i++) {
                JSONObject s = arr.getJSONObject(i);
                ContentValues v = new ContentValues();
                v.put("code", s.getString("code"));
                v.put("name", s.getString("name"));
                v.put("primary_biometric", s.optString("primary_biometric"));
                v.put("secondary_biometric", s.optString("secondary_biometric"));
                db.insert("species", null, v);
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    /** [code, name, primary, secondary] rows. Falls back to the SRS species list before the first sync. */
    public synchronized List<String[]> species() {
        List<String[]> out = new ArrayList<>();
        try (Cursor c = getReadableDatabase().rawQuery("SELECT code, name, primary_biometric, secondary_biometric FROM species ORDER BY rowid", null)) {
            while (c.moveToNext()) out.add(new String[]{c.getString(0), c.getString(1), c.getString(2), c.getString(3)});
        }
        if (out.isEmpty()) {
            String[][] d = {{"cattle", "Cattle", "muzzle"}, {"buffalo", "Buffalo", "face"}, {"sheep", "Sheep", "face"},
                    {"goat", "Goat", "face"}, {"pig", "Pig", "face"}, {"horse", "Horse", "face"}, {"donkey", "Donkey", "face"},
                    {"camel", "Camel", "face"}, {"chicken", "Chicken", "face"}, {"duck", "Duck", "face"},
                    {"goose", "Goose", "face"}, {"turkey", "Turkey", "face"}, {"rabbit", "Rabbit", "face"}};
            for (String[] s : d) out.add(new String[]{s[0], s[1], s[2], null});
        }
        return out;
    }

    public synchronized void replaceAnimals(JSONArray rows) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            db.delete("animals", null, null);
            for (int i = 0; i < rows.length(); i++) {
                JSONObject a = rows.getJSONObject(i);
                ContentValues v = new ContentValues();
                v.put("id", a.getLong("id"));
                v.put("abis_id", a.getString("abis_id"));
                v.put("name", a.isNull("name") ? null : a.optString("name"));
                v.put("species", a.optString("species"));
                v.put("breed", a.isNull("breed") ? null : a.optString("breed"));
                v.put("sex", a.optString("sex"));
                v.put("rfid", a.isNull("rfid") ? null : a.optString("rfid"));
                v.put("ear_tag", a.isNull("ear_tag") ? null : a.optString("ear_tag"));
                v.put("status", a.optString("status"));
                v.put("enrollment_status", a.optString("enrollment_status"));
                if (!a.isNull("photo_id") && a.has("photo_id")) v.put("photo_id", a.optLong("photo_id"));
                if (!a.isNull("date_of_birth") && a.has("date_of_birth")) v.put("date_of_birth", a.optString("date_of_birth"));
                db.insert("animals", null, v);
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    /** Cached animals matching a search, as JSON objects shaped like the server's list rows. */
    public synchronized List<JSONObject> searchAnimals(String q, int limit) {
        List<JSONObject> out = new ArrayList<>();
        String like = "%" + (q == null ? "" : q.trim()) + "%";
        try (Cursor c = getReadableDatabase().rawQuery("SELECT id, abis_id, name, species, breed, sex, rfid, ear_tag, status, enrollment_status, photo_id, date_of_birth"
                + " FROM animals WHERE abis_id LIKE ? OR name LIKE ? OR rfid LIKE ? OR ear_tag LIKE ? ORDER BY id DESC LIMIT " + limit,
                new String[]{like, like, like, like})) {
            String[] cols = {"id", "abis_id", "name", "species", "breed", "sex", "rfid", "ear_tag", "status", "enrollment_status", "photo_id", "date_of_birth"};
            while (c.moveToNext()) {
                JSONObject o = new JSONObject();
                for (int i = 0; i < cols.length; i++) {
                    ApiClient.put(o, cols[i], c.isNull(i) ? JSONObject.NULL : (i == 0 || i == 10) ? (Object) c.getLong(i) : c.getString(i));
                }
                out.add(o);
            }
        }
        return out;
    }

    public synchronized void setMeta(String k, String v) {
        ContentValues cv = new ContentValues();
        cv.put("key", k);
        cv.put("value", v);
        getWritableDatabase().insertWithOnConflict("meta", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized String meta(String k) {
        try (Cursor c = getReadableDatabase().rawQuery("SELECT value FROM meta WHERE key = ?", new String[]{k})) {
            return c.moveToFirst() ? c.getString(0) : null;
        }
    }
}

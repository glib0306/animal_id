package org.abis.mobile;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.Charset;

/**
 * ABIS server REST client. Plain Java + org.json, so it also runs in JVM unit tests.
 * All calls block: never call them on the UI thread.
 */
public class ApiClient {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private final String baseUrl;
    private volatile String token;
    public int connectTimeoutMs = 5000;
    public int readTimeoutMs = 90000;   // CPU-only recognition can take several seconds

    public ApiClient(String baseUrl, String token) {
        String b = baseUrl == null ? "" : baseUrl.trim();
        while (b.endsWith("/")) b = b.substring(0, b.length() - 1);
        this.baseUrl = b;
        this.token = token;
    }

    public String baseUrl() { return baseUrl; }
    public String token() { return token; }
    public void setToken(String t) { token = t; }

    public static String enc(String s) {
        try {
            return URLEncoder.encode(s == null ? "" : s, "UTF-8");
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    // ---------- endpoints ----------

    /** Returns {token, user}. */
    public JSONObject login(String username, String password) throws IOException {
        JSONObject body = new JSONObject();
        put(body, "username", username);
        put(body, "password", password);
        JSONObject r = json("POST", "/api/auth/login", body);
        token = r.optString("token", null);
        return r;
    }

    public JSONObject me() throws IOException { return json("GET", "/api/auth/me", null); }

    public void changePassword(String current, String next) throws IOException {
        JSONObject b = new JSONObject();
        put(b, "current_password", current);
        put(b, "new_password", next);
        json("POST", "/api/auth/password", b);
    }

    public void logout() {
        try { json("POST", "/api/auth/logout", null); } catch (IOException ignored) { }
        token = null;
    }

    public JSONArray species() throws IOException { return array("/api/species"); }

    /** Counts, today's results and recent identifications (needs animals.read). */
    public JSONObject dashboard() throws IOException { return json("GET", "/api/dashboard", null); }

    public JSONObject animals(String search, int limit) throws IOException {
        return json("GET", "/api/animals?status=active&limit=" + limit + "&search=" + enc(search), null);
    }

    public JSONObject animal(long id) throws IOException { return json("GET", "/api/animals/" + id, null); }

    public JSONObject createAnimal(JSONObject fields) throws IOException { return json("POST", "/api/animals", fields); }

    public JSONObject enroll(long animalId, String biometricType, String view, java.io.File... photos) throws IOException {
        Multipart m = new Multipart().field("biometric_type", biometricType).field("view", view);
        for (java.io.File f : photos) m.file("images", f);
        return multipart("/api/animals/" + animalId + "/enroll", m);
    }

    public JSONObject identify(java.io.File photo, String species, String biometricType, String location,
                               String capturedAt, String clientRef) throws IOException {
        Multipart m = new Multipart().file("image", photo)
                .field("biometric_type", biometricType)
                .field("species", species == null || species.isEmpty() ? null : species)
                .field("location", location == null || location.isEmpty() ? null : location)
                .field("captured_at", capturedAt)
                .field("client_ref", clientRef);
        return multipart("/api/identify", m);
    }

    public JSONObject verify(long eventId, boolean correct, Long animalId) throws IOException {
        JSONObject b = new JSONObject();
        put(b, "correct", correct);
        if (animalId != null) put(b, "animal_id", animalId);
        return json("POST", "/api/events/" + eventId + "/verify", b);
    }

    public JSONObject registerUnknown(long unknownId, String species, String name) throws IOException {
        JSONObject b = new JSONObject();
        put(b, "species", species);
        put(b, "name", name);
        return json("POST", "/api/unknowns/" + unknownId + "/register", b);
    }

    public JSONObject createObservation(JSONObject fields) throws IOException { return json("POST", "/api/observations", fields); }

    public JSONArray observations(long animalId) throws IOException { return array("/api/observations?animal_id=" + animalId); }

    public byte[] image(long imageId) throws IOException {
        HttpURLConnection c = open("GET", "/api/images/" + imageId);
        return readOk(c);
    }

    // ---------- transport ----------

    private HttpURLConnection open(String method, String path) throws IOException {
        if (baseUrl.isEmpty()) throw new ApiException(0, "Server address is not set.");
        try {
            HttpURLConnection c = (HttpURLConnection) new URL(baseUrl + path).openConnection();
            c.setRequestMethod(method);
            c.setConnectTimeout(connectTimeoutMs);
            c.setReadTimeout(readTimeoutMs);
            c.setUseCaches(false);
            c.setRequestProperty("Accept", "application/json");
            if (token != null) c.setRequestProperty("Authorization", "Bearer " + token);
            return c;
        } catch (java.net.MalformedURLException e) {
            throw new ApiException(0, "Invalid server address: " + baseUrl);
        }
    }

    private JSONObject json(String method, String path, JSONObject body) throws IOException {
        HttpURLConnection c = open(method, path);
        try {
            if (body != null) {
                byte[] bytes = body.toString().getBytes(UTF8);
                c.setDoOutput(true);
                c.setFixedLengthStreamingMode(bytes.length);
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                try (OutputStream o = c.getOutputStream()) { o.write(bytes); }
            }
            return parseObject(readOk(c));
        } catch (ApiException e) {
            throw e;
        } catch (IOException e) {
            throw new ApiException(0, "Cannot reach the ABIS server (" + e.getMessage() + ")");
        }
    }

    private JSONArray array(String path) throws IOException {
        HttpURLConnection c = open("GET", path);
        try {
            return new JSONArray(new String(readOk(c), UTF8));
        } catch (JSONException e) {
            throw new ApiException(502, "Bad response from server");
        } catch (ApiException e) {
            throw e;
        } catch (IOException e) {
            throw new ApiException(0, "Cannot reach the ABIS server (" + e.getMessage() + ")");
        }
    }

    private JSONObject multipart(String path, Multipart m) throws IOException {
        HttpURLConnection c = open("POST", path);
        try {
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", m.contentType());
            c.setFixedLengthStreamingMode((int) m.length());
            try (OutputStream o = c.getOutputStream()) { m.writeTo(o); }
            return parseObject(readOk(c));
        } catch (ApiException e) {
            throw e;
        } catch (IOException e) {
            throw new ApiException(0, "Cannot reach the ABIS server (" + e.getMessage() + ")");
        }
    }

    private static byte[] readOk(HttpURLConnection c) throws IOException {
        int status;
        try {
            status = c.getResponseCode();
        } catch (IOException e) {
            throw new ApiException(0, "Cannot reach the ABIS server (" + e.getMessage() + ")");
        }
        InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
        byte[] data = in == null ? new byte[0] : readAll(in);
        if (status >= 400) {
            String msg = "HTTP " + status;
            try {
                msg = new JSONObject(new String(data, UTF8)).optString("error", msg);
            } catch (JSONException ignored) { }
            throw new ApiException(status, msg);
        }
        return data;
    }

    static byte[] readAll(InputStream in) throws IOException {
        try {
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toByteArray();
        } finally {
            in.close();
        }
    }

    private static JSONObject parseObject(byte[] data) throws ApiException {
        try {
            return data.length == 0 ? new JSONObject() : new JSONObject(new String(data, UTF8));
        } catch (JSONException e) {
            throw new ApiException(502, "Bad response from server");
        }
    }

    static void put(JSONObject o, String k, Object v) {
        try {
            o.put(k, v);
        } catch (JSONException e) {
            throw new RuntimeException(e);
        }
    }
}

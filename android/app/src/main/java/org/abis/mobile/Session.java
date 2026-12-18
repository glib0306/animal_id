package org.abis.mobile;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Server address, session token and the signed-in user, kept in private app preferences. */
public final class Session {
    private static final String PREFS = "abis.session";

    private Session() { }

    private static SharedPreferences p(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static String serverUrl(Context c) { return p(c).getString("server", ""); }

    public static String token(Context c) { return p(c).getString("token", null); }

    public static String username(Context c) { return p(c).getString("username", ""); }

    public static JSONObject user(Context c) {
        try {
            return new JSONObject(p(c).getString("user", "{}"));
        } catch (JSONException e) {
            return new JSONObject();
        }
    }

    public static boolean can(Context c, String permission) {
        JSONArray perms = user(c).optJSONArray("permissions");
        if (perms == null) return false;
        for (int i = 0; i < perms.length(); i++) if (permission.equals(perms.optString(i))) return true;
        return false;
    }

    public static void save(Context c, String server, String username, String token, JSONObject user) {
        p(c).edit().putString("server", server).putString("username", username).putString("token", token)
                .putString("user", user == null ? "{}" : user.toString()).apply();
    }

    public static void setUser(Context c, JSONObject user) {
        p(c).edit().putString("user", user.toString()).apply();
    }

    /** Signing out keeps the server address and username, and keeps queued work for the next sign-in. */
    public static void clear(Context c) {
        p(c).edit().remove("token").remove("user").apply();
    }

    public static ApiClient api(Context c) {
        return new ApiClient(serverUrl(c), token(c));
    }
}

package org.abis.mobile;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** One queued action waiting to be sent to the ABIS server. */
public class OutboxItem {
    public static final String ANIMAL = "animal";
    public static final String ENROLL = "enroll";
    public static final String IDENTIFY = "identify";
    public static final String OBSERVATION = "observation";

    public static final String PENDING = "pending";
    public static final String DONE = "done";
    public static final String FAILED = "failed";   // the server refused it; retrying will not help

    public long id;
    public String kind;
    public String clientRef;      // UUID sent to the server so retries are not duplicated
    public JSONObject payload;
    public List<String> photos = new ArrayList<>();
    public String status = PENDING;
    public int attempts;
    public String lastError;
    public String result;         // server JSON response once done
    public long serverId;         // for ANIMAL: server animal id once created
    public String serverLabel;    // for ANIMAL: generated ABIS ID
    public long createdAt;

    public String describe() {
        String p = payload == null ? "" : payload.toString();
        switch (kind) {
            case ANIMAL:
                return "Register " + payload.optString("species") + (payload.optString("name").isEmpty() ? "" : " \"" + payload.optString("name") + "\"")
                        + (serverLabel != null ? " → " + serverLabel : "");
            case ENROLL:
                return "Enroll " + photos.size() + " photo(s), " + payload.optString("biometric_type") + "/" + payload.optString("view")
                        + " for " + payload.optString("animal_label");
            case IDENTIFY:
                return "Identify photo (" + payload.optString("biometric_type") + ")";
            case OBSERVATION:
                return "Observation of " + payload.optString("animal_label");
            default:
                return kind + " " + p;
        }
    }
}

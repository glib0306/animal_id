package org.abis.mobile;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

/** Sync engine behaviour against a fake ABIS server. */
public class SyncEngineTest {

    /** In-memory OutboxStore. */
    static class MemStore implements OutboxStore {
        final Map<Long, OutboxItem> items = new LinkedHashMap<>();
        long next = 1;

        public long add(OutboxItem it) { it.id = next++; items.put(it.id, it); return it.id; }
        public List<OutboxItem> pending() {
            List<OutboxItem> l = new ArrayList<>();
            for (OutboxItem it : items.values()) if (OutboxItem.PENDING.equals(it.status)) l.add(it);
            return l;
        }
        public OutboxItem get(long id) { return items.get(id); }
        public OutboxItem byClientRef(String ref) {
            for (OutboxItem it : items.values()) if (it.clientRef.equals(ref)) return it;
            return null;
        }
        public void update(OutboxItem it) { items.put(it.id, it); }
    }

    private MiniHttpServer server;
    private final List<String> handlerErrors = Collections.synchronizedList(new ArrayList<String>());
    private final List<String> calls = Collections.synchronizedList(new ArrayList<String>());
    private volatile int animalStatus = 201;
    private volatile int nextAnimalId = 41;
    private File tmp;

    @Before
    public void start() throws Exception {
        tmp = File.createTempFile("abis", "dir");
        tmp.delete();
        tmp.mkdirs();
        server = new MiniHttpServer(ex -> {
            try {
                return handle(ex);
            } catch (Throwable e) {
                handlerErrors.add(String.valueOf(e));
                throw e;
            }
        });
    }

    private MiniHttpServer.Response handle(MiniHttpServer.Request ex) throws Exception {
        String path = ex.path;
        String text = new String(ex.body, "ISO-8859-1");
        calls.add(ex.method + " " + path + (ex.headers.get("authorization") != null ? " auth" : ""));
        int status = 200;
        String resp;
        if (path.equals("/api/animals")) {
            status = animalStatus;
            if (status >= 400) resp = "{\"error\":\"Choose a valid species.\"}";
            else {
                JSONObject in = new JSONObject(text);
                assertTrue("client_ref must be sent", in.has("client_ref"));
                resp = "{\"id\":" + nextAnimalId + ",\"abis_id\":\"CAT-2026-0000" + nextAnimalId + "\"}";
            }
        } else if (path.matches("/api/animals/\\d+/enroll")) {
            assertTrue(text.contains("name=\"images\"; filename="));
            assertTrue(text.contains("name=\"view\"\r\n\r\nfront"));
            resp = "{\"accepted\":1,\"rejected\":0,\"enrollment_status\":\"partial\",\"results\":[{\"status\":\"accepted\"}]}";
        } else if (path.equals("/api/identify")) {
            assertTrue(text.contains("name=\"client_ref\""));
            resp = "{\"results\":[{\"event_id\":7,\"result\":\"confirmed\",\"similarity\":0.97,\"animal\":{\"id\":41,\"abis_id\":\"CAT-2026-000041\"}}]}";
        } else if (path.equals("/api/observations")) {
            JSONObject in = new JSONObject(text);
            assertEquals("CAT-2026-000041", in.getString("animal_id"));
            assertFalse("internal fields must not be sent", in.has("animal_ref"));
            status = 201;
            resp = "{\"id\":3}";
        } else {
            status = 404;
            resp = "{\"error\":\"Not found.\"}";
        }
        return new MiniHttpServer.Response(status, resp);
    }

    @After
    public void stop() {
        server.stop();
        assertTrue("fake server assertions: " + handlerErrors, handlerErrors.isEmpty());
    }

    private ApiClient api() {
        return new ApiClient("http://127.0.0.1:" + server.port(), "tok");
    }

    private File photo() throws Exception {
        File f = File.createTempFile("photo", ".jpg", tmp);
        try (OutputStream o = new FileOutputStream(f)) { o.write(new byte[]{(byte) 0xFF, (byte) 0xD8, (byte) 0xFF, 1, 2, 3}); }
        return f;
    }

    private OutboxItem item(String kind, String ref, String json, File... photos) throws Exception {
        OutboxItem it = new OutboxItem();
        it.kind = kind;
        it.clientRef = ref;
        it.payload = new JSONObject(json);
        for (File f : photos) it.photos.add(f.getAbsolutePath());
        return it;
    }

    @Test
    public void registersOfflineAnimalThenEnrollsAndObservesIt() throws Exception {
        MemStore s = new MemStore();
        File p = photo();
        s.add(item(OutboxItem.ANIMAL, "ref-animal-1", "{\"species\":\"cattle\",\"name\":\"Daisy\"}"));
        s.add(item(OutboxItem.ENROLL, "ref-enroll-1", "{\"animal_ref\":\"ref-animal-1\",\"biometric_type\":\"muzzle\",\"view\":\"front\"}", p));
        s.add(item(OutboxItem.OBSERVATION, "ref-obs-1", "{\"animal_ref\":\"ref-animal-1\",\"animal_label\":\"Daisy\",\"location\":\"barn\"}"));

        SyncEngine.Result r = new SyncEngine(api(), s).runOnce();

        assertEquals(3, r.sent);
        assertEquals(0, r.waiting);
        assertEquals(0, r.photosRejected);
        assertEquals("CAT-2026-000041", s.byClientRef("ref-animal-1").serverLabel);
        assertTrue(calls.contains("POST /api/animals/41/enroll auth"));
        assertFalse("sent photos are deleted from the phone", p.exists());
    }

    @Test
    public void keepsEverythingQueuedWhenServerIsUnreachable() throws Exception {
        MemStore s = new MemStore();
        File p = photo();
        s.add(item(OutboxItem.IDENTIFY, "ref-id-1", "{\"biometric_type\":\"body\"}", p));
        ApiClient dead = new ApiClient("http://127.0.0.1:1", "tok");
        dead.connectTimeoutMs = 1000;

        SyncEngine.Result r = new SyncEngine(dead, s).runOnce();

        assertEquals(0, r.sent);
        assertEquals(1, r.waiting);
        assertNotNull(r.stoppedBecause);
        OutboxItem it = s.get(1);
        assertEquals(OutboxItem.PENDING, it.status);
        assertEquals(1, it.attempts);
        assertTrue("photo kept for the retry", p.exists());

        // Back on the farm network: the same item goes through.
        r = new SyncEngine(api(), s).runOnce();
        assertEquals(1, r.sent);
        assertTrue(s.get(1).result.contains("CAT-2026-000041"));
    }

    @Test
    public void refusedRegistrationFailsItAndItsDependants() throws Exception {
        animalStatus = 400;
        MemStore s = new MemStore();
        s.add(item(OutboxItem.ANIMAL, "ref-animal-2", "{\"species\":\"unicorn\"}"));
        s.add(item(OutboxItem.ENROLL, "ref-enroll-2", "{\"animal_ref\":\"ref-animal-2\",\"biometric_type\":\"body\",\"view\":\"front\"}", photo()));
        s.add(item(OutboxItem.IDENTIFY, "ref-id-2", "{\"biometric_type\":\"body\"}", photo()));

        SyncEngine.Result r = new SyncEngine(api(), s).runOnce();

        assertEquals(OutboxItem.FAILED, s.get(1).status);
        assertEquals("Choose a valid species.", s.get(1).lastError);
        assertEquals(OutboxItem.FAILED, s.get(2).status);
        assertTrue(s.get(2).lastError.contains("registration was refused"));
        assertEquals("unrelated items still sync", OutboxItem.DONE, s.get(3).status);
        assertEquals(2, r.failed);
        assertEquals(1, r.sent);
    }

    @Test
    public void missingPhotoIsReportedNotRetriedForever() throws Exception {
        MemStore s = new MemStore();
        File p = photo();
        s.add(item(OutboxItem.IDENTIFY, "ref-id-3", "{\"biometric_type\":\"body\"}", p));
        assertTrue(p.delete());
        new SyncEngine(api(), s).runOnce();
        assertEquals(OutboxItem.FAILED, s.get(1).status);
        assertTrue(s.get(1).lastError.contains("missing"));
    }

    @Test
    public void serverAddressIsNormalised() {
        assertEquals("http://192.168.1.10:8420", LoginActivity.normalise(" 192.168.1.10 "));
        assertEquals("http://192.168.1.10:9000", LoginActivity.normalise("192.168.1.10:9000/"));
        assertEquals("https://abis.farm:8443", LoginActivity.normalise("https://abis.farm:8443"));
    }

    @Test
    public void multipartLengthMatchesBytesWritten() throws Exception {
        Multipart m = new Multipart().field("species", "cattle").field("skip", null).file("image", photo());
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        m.writeTo(bo);
        assertEquals(m.length(), bo.size());
        assertFalse(new String(bo.toByteArray(), "ISO-8859-1").contains("skip"));
    }

    @SuppressWarnings("unused")
    private static String read(InputStream in) throws Exception {
        return new String(ApiClient.readAll(in), "UTF-8");
    }
}

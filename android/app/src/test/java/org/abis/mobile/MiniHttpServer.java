package org.abis.mobile;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Tiny HTTP/1.1 test server (one request per connection). Unit tests compile against android.jar,
 * which hides the JDK's com.sun.net.httpserver, so this stands in for it.
 */
class MiniHttpServer {
    static class Request {
        String method, path;
        Map<String, String> headers = new HashMap<>();
        byte[] body;
    }

    static class Response {
        int status;
        String body;

        Response(int status, String body) {
            this.status = status;
            this.body = body;
        }
    }

    interface Handler {
        Response handle(Request r) throws Exception;
    }

    private final ServerSocket socket;
    private volatile boolean running = true;

    MiniHttpServer(final Handler handler) throws IOException {
        socket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        Thread t = new Thread(() -> {
            while (running) {
                try (Socket s = socket.accept()) {
                    serve(s, handler);
                } catch (IOException e) {
                    if (!running) return;
                }
            }
        });
        t.setDaemon(true);
        t.start();
    }

    int port() { return socket.getLocalPort(); }

    void stop() {
        running = false;
        try { socket.close(); } catch (IOException ignored) { }
    }

    private static String line(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1 && c != '\n') if (c != '\r') b.write(c);
        return b.toString("ISO-8859-1");
    }

    private static void serve(Socket s, Handler h) throws IOException {
        InputStream in = s.getInputStream();
        Request r = new Request();
        String[] first = line(in).split(" ");
        r.method = first[0];
        r.path = first[1].split("\\?")[0];
        String l;
        while (!(l = line(in)).isEmpty()) {
            int i = l.indexOf(':');
            r.headers.put(l.substring(0, i).trim().toLowerCase(Locale.US), l.substring(i + 1).trim());
        }
        int len = Integer.parseInt(r.headers.containsKey("content-length") ? r.headers.get("content-length") : "0");
        r.body = new byte[len];
        int off = 0;
        while (off < len) {
            int n = in.read(r.body, off, len - off);
            if (n < 0) break;
            off += n;
        }
        Response resp;
        try {
            resp = h.handle(r);
        } catch (Throwable e) {   // includes failed assertions: surface them as a 500 with the message
            resp = new Response(500, "{\"error\":\"test handler: " + String.valueOf(e.getMessage()).replace('"', '\'') + "\"}");
        }
        byte[] out = resp.body.getBytes("UTF-8");
        OutputStream o = s.getOutputStream();
        o.write(("HTTP/1.1 " + resp.status + " X\r\nContent-Type: application/json\r\nContent-Length: " + out.length
                + "\r\nConnection: close\r\n\r\n").getBytes("ISO-8859-1"));
        o.write(out);
        o.flush();
    }
}

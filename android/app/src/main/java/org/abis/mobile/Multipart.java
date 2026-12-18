package org.abis.mobile;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.Charset;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;

/** Minimal multipart/form-data body writer (text fields and files), streamed. */
public class Multipart {
    private static final Charset UTF8 = Charset.forName("UTF-8");
    private final String boundary;
    private final List<Object[]> parts = new ArrayList<>();

    public Multipart() {
        byte[] b = new byte[16];
        new SecureRandom().nextBytes(b);
        StringBuilder sb = new StringBuilder("----abis");
        for (byte x : b) sb.append(String.format("%02x", x));
        boundary = sb.toString();
    }

    public String contentType() {
        return "multipart/form-data; boundary=" + boundary;
    }

    public Multipart field(String name, String value) {
        if (value != null) parts.add(new Object[]{safe(name), value});
        return this;
    }

    public Multipart file(String name, File file) {
        parts.add(new Object[]{safe(name), file});
        return this;
    }

    /** Field names and file names are ours, but never let CR/LF/quotes into headers. */
    static String safe(String s) {
        return s.replaceAll("[\\r\\n\"]", "_");
    }

    public long length() {
        long n = 0;
        for (Object[] p : parts) {
            n += header(p).length;
            n += p[1] instanceof File ? ((File) p[1]).length() : ((String) p[1]).getBytes(UTF8).length;
            n += 2;
        }
        return n + ("--" + boundary + "--\r\n").getBytes(UTF8).length;
    }

    private byte[] header(Object[] p) {
        String h = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"" + p[0] + "\"";
        if (p[1] instanceof File) {
            h += "; filename=\"" + safe(((File) p[1]).getName()) + "\"\r\nContent-Type: image/jpeg";
        }
        return (h + "\r\n\r\n").getBytes(UTF8);
    }

    public void writeTo(OutputStream out) throws IOException {
        byte[] buf = new byte[16384];
        for (Object[] p : parts) {
            out.write(header(p));
            if (p[1] instanceof File) {
                try (InputStream in = new FileInputStream((File) p[1])) {
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
            } else {
                out.write(((String) p[1]).getBytes(UTF8));
            }
            out.write("\r\n".getBytes(UTF8));
        }
        out.write(("--" + boundary + "--\r\n").getBytes(UTF8));
    }
}

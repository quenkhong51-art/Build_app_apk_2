package io.octopus.mobile;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.Reader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * HTTP gốc cho agent (không bị CORS như fetch trong WebView). Hỗ trợ stream (SSE) cho câu trả lời mô hình.
 * Callback JS: __native.chunk(id,text) / __native.end(id,status,text) cho stream; __native.http(id,status,text,meta) cho thường.
 */
class NativeHttp {
    private final MainActivity act;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, HttpURLConnection> live = new ConcurrentHashMap<>();
    private final Set<String> cancelled = ConcurrentHashMap.newKeySet();

    NativeHttp(MainActivity a) {
        act = a;
    }

    void request(String id, String method, String url, String headersJson, String body, boolean stream) {
        pool.execute(() -> {
            HttpURLConnection c = null;
            try {
                c = (HttpURLConnection) new URL(url).openConnection();
                live.put(id, c);
                c.setConnectTimeout(20000);
                int readTo = stream ? 210000 : 60000;   // dự phòng: JS tự huỷ khi treo; JS báo giới hạn thật qua header nội bộ
                c.setRequestMethod(method);
                c.setInstanceFollowRedirects(true);
                c.setUseCaches(false);
                if (headersJson != null && !headersJson.isEmpty()) {
                    JSONObject h = new JSONObject(headersJson);
                    Iterator<String> it = h.keys();
                    while (it.hasNext()) {
                        String k = it.next();
                        if ("X-Octo-Read-Timeout".equalsIgnoreCase(k)) {   // header nội bộ, KHÔNG gửi lên máy chủ
                            try { readTo = Math.max(0, Integer.parseInt(h.getString(k).trim())); } catch (Exception ignored) { }
                            continue;
                        }
                        c.setRequestProperty(k, h.getString(k));
                    }
                }
                c.setReadTimeout(readTo);   // 0 = không giới hạn (người dùng tắt tự huỷ)
                if (body != null && !body.isEmpty()) {
                    byte[] b = body.getBytes(StandardCharsets.UTF_8);
                    c.setDoOutput(true);
                    c.setFixedLengthStreamingMode(b.length);
                    try (OutputStream o = c.getOutputStream()) {
                        o.write(b);
                    }
                }
                int code = c.getResponseCode();
                InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
                if (stream && code < 400 && in != null) {
                    try (Reader r = new InputStreamReader(in, StandardCharsets.UTF_8)) {
                        char[] buf = new char[8192];
                        int n;
                        while ((n = r.read(buf)) > 0) {
                            if (cancelled.contains(id)) break;
                            act.js("__native.chunk(" + JSONObject.quote(id) + "," + JSONObject.quote(new String(buf, 0, n)) + ")");
                        }
                    }
                    act.js("__native.end(" + JSONObject.quote(id) + "," + (cancelled.contains(id) ? -1 : code) + ",'')");
                } else {
                    String text = in == null ? "" : read(in, charsetOf(c.getContentType()), 6_000_000);
                    if (stream) {
                        act.js("__native.end(" + JSONObject.quote(id) + "," + code + "," + JSONObject.quote(text) + ")");
                    } else {
                        JSONObject meta = new JSONObject();
                        meta.put("url", c.getURL().toString());
                        meta.put("contentType", c.getContentType() == null ? "" : c.getContentType());
                        act.js("__native.http(" + JSONObject.quote(id) + "," + code + "," + JSONObject.quote(text) + "," + meta + ")");
                    }
                }
            } catch (Exception e) {
                int st = cancelled.contains(id) ? -1 : 0;
                String msg = JSONObject.quote(e.getClass().getSimpleName() + ": " + e.getMessage());
                if (stream) act.js("__native.end(" + JSONObject.quote(id) + "," + st + "," + msg + ")");
                else act.js("__native.http(" + JSONObject.quote(id) + "," + st + "," + msg + ",{})");
            } finally {
                live.remove(id);
                cancelled.remove(id);
                if (c != null) c.disconnect();
            }
        });
    }

    void cancel(String id) {
        cancelled.add(id);
        HttpURLConnection c = live.get(id);
        if (c != null) pool.execute(c::disconnect);
    }

    private static Charset charsetOf(String contentType) {
        if (contentType != null) {
            Matcher m = Pattern.compile("charset=([\\w-]+)", Pattern.CASE_INSENSITIVE).matcher(contentType);
            if (m.find()) {
                try {
                    return Charset.forName(m.group(1));
                } catch (Exception ignored) {
                }
            }
        }
        return StandardCharsets.UTF_8;
    }

    private static String read(InputStream in, Charset cs, int max) throws java.io.IOException {
        try (InputStream is = in) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = is.read(buf)) > 0 && bos.size() < max) bos.write(buf, 0, n);
            return new String(bos.toByteArray(), cs);
        }
    }
}

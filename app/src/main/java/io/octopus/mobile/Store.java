package io.octopus.mobile;

import android.content.Context;

import org.json.JSONArray;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;

/** Lưu trữ cục bộ (đoạn chat, cài đặt) trong bộ nhớ riêng của app. */
class Store {
    private final File root;

    Store(Context c) {
        root = new File(c.getFilesDir(), "store");
        root.mkdirs();
    }

    private File file(String name) {
        if (name == null || !name.matches("^[A-Za-z0-9_.\\-/]{1,160}$") || name.contains("..")) throw new IllegalArgumentException("tên không hợp lệ");
        return new File(root, name);
    }

    synchronized String read(String name) {
        try {
            File f = file(name);
            if (!f.isFile()) return null;
            byte[] b = new byte[(int) f.length()];
            try (FileInputStream in = new FileInputStream(f)) {
                int off = 0, n;
                while (off < b.length && (n = in.read(b, off, b.length - off)) > 0) off += n;
            }
            return new String(b, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    synchronized boolean write(String name, String text) {
        try {
            File f = file(name);
            File dir = f.getParentFile();
            if (dir != null) dir.mkdirs();
            File tmp = new File(f.getPath() + ".tmp");
            try (FileOutputStream o = new FileOutputStream(tmp)) {
                o.write(text.getBytes(StandardCharsets.UTF_8));
                o.getFD().sync();
            }
            return tmp.renameTo(f);
        } catch (Exception e) {
            return false;
        }
    }

    /** Ghi thêm (append-only) — dùng cho nhật ký kiểm toán; tự cắt bớt khi quá lớn. */
    synchronized boolean append(String name, String text) {
        try {
            File f = file(name);
            File dir = f.getParentFile();
            if (dir != null) dir.mkdirs();
            try (FileOutputStream o = new FileOutputStream(f, true)) {
                o.write(text.getBytes(StandardCharsets.UTF_8));
            }
            if (f.length() > 3_000_000L) trim(f, 1_500_000L);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** Đọc phần cuối file (bỏ dòng đầu bị cắt dở) — xem nhật ký mới nhất mà không tải cả file. */
    synchronized String tail(String name, int maxBytes) {
        try {
            File f = file(name);
            if (!f.isFile()) return "";
            long len = f.length(), start = Math.max(0, len - Math.max(0, maxBytes));
            try (java.io.RandomAccessFile r = new java.io.RandomAccessFile(f, "r")) {
                r.seek(start);
                byte[] b = new byte[(int) (len - start)];
                r.readFully(b);
                String s = new String(b, StandardCharsets.UTF_8);
                if (start > 0) {
                    int nl = s.indexOf('\n');
                    if (nl >= 0) s = s.substring(nl + 1);
                }
                return s;
            }
        } catch (Exception e) {
            return "";
        }
    }

    private void trim(File f, long keep) {
        try {
            String s = tail(f.getName(), (int) keep);
            File tmp = new File(f.getPath() + ".tmp");
            try (FileOutputStream o = new FileOutputStream(tmp)) {
                o.write(s.getBytes(StandardCharsets.UTF_8));
                o.getFD().sync();
            }
            //noinspection ResultOfMethodCallIgnored
            tmp.renameTo(f);
        } catch (Exception ignored) {
        }
    }

    synchronized String list(String dir) {
        JSONArray a = new JSONArray();
        try {
            File d = dir == null || dir.isEmpty() ? root : file(dir);
            String[] names = d.list();
            if (names != null) for (String n : names) if (!n.endsWith(".tmp")) a.put(n);
        } catch (Exception ignored) {
        }
        return a.toString();
    }

    synchronized boolean delete(String name) {
        try {
            return file(name).delete();
        } catch (Exception e) {
            return false;
        }
    }
}

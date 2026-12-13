package io.octopus.mobile;

import android.os.Build;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

/** Chạy tiến trình có timeout, huỷ theo id, stdin tuỳ chọn, giữ phần cuối của stdout/stderr. */
class ProcRunner {
    static final int OUT_LIMIT = 256 * 1024;
    static final Map<String, Process> PROCS = new ConcurrentHashMap<>();

    static LinuxEnv.Result run(List<String> cmd, Map<String, String> env, File dir, int timeoutSec, String id, String stdin) {
        LinuxEnv.Result r = new LinuxEnv.Result();
        try {
            ProcessBuilder pb = new ProcessBuilder(cmd);
            if (env != null) {
                pb.environment().clear();
                pb.environment().putAll(env);
            }
            if (dir != null && dir.isDirectory()) pb.directory(dir);
            Process proc = pb.start();
            if (id != null) PROCS.put(id, proc);
            final byte[] input = stdin == null ? null : stdin.getBytes(StandardCharsets.UTF_8);
            Thread feeder = new Thread(() -> {
                try (OutputStream o = proc.getOutputStream()) {
                    if (input != null) o.write(input);
                } catch (IOException ignored) {
                }
            });
            feeder.setDaemon(true);
            feeder.start();
            Gobbler out = new Gobbler(proc.getInputStream()), err = new Gobbler(proc.getErrorStream());
            out.start();
            err.start();
            boolean done = proc.waitFor(Math.max(1, timeoutSec), TimeUnit.SECONDS);
            if (!done) {
                r.timedOut = true;
                kill(proc);
                proc.waitFor(5, TimeUnit.SECONDS);
            }
            out.join(3000);
            err.join(3000);
            r.cancelled = id != null && !PROCS.containsKey(id);
            r.exitCode = r.timedOut ? 124 : (proc.isAlive() ? -1 : proc.exitValue());
            r.stdout = out.text();
            r.stderr = err.text();
            r.truncated = out.total > OUT_LIMIT || err.total > OUT_LIMIT;
        } catch (Exception e) {
            r.stderr = "Không chạy được lệnh: " + e;
            r.exitCode = 126;
        } finally {
            if (id != null) PROCS.remove(id);
        }
        return r;
    }

    static void cancel(String id) {
        Process p = PROCS.remove(id);
        if (p != null) kill(p);
    }

    static void kill(Process p) {
        p.destroy();
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                if (!p.waitFor(2, TimeUnit.SECONDS)) p.destroyForcibly();
            } catch (InterruptedException ignored) {
            }
        }
    }

    /** Đọc luồng, giữ phần cuối (tối đa OUT_LIMIT byte). */
    static class Gobbler extends Thread {
        final InputStream in;
        final ByteArrayOutputStream buf = new ByteArrayOutputStream();
        long total;

        Gobbler(InputStream in) {
            this.in = in;
            setDaemon(true);
        }

        @Override
        public void run() {
            byte[] b = new byte[8192];
            int n;
            try {
                while ((n = in.read(b)) > 0) {
                    synchronized (this) {
                        total += n;
                        buf.write(b, 0, n);
                        if (buf.size() > OUT_LIMIT * 2) {
                            byte[] all = buf.toByteArray();
                            buf.reset();
                            buf.write(all, all.length - OUT_LIMIT, OUT_LIMIT);
                        }
                    }
                }
            } catch (IOException ignored) {
            }
        }

        synchronized String text() {
            byte[] all = buf.toByteArray();
            int off = Math.max(0, all.length - OUT_LIMIT);
            return new String(all, off, all.length - off, StandardCharsets.UTF_8);
        }
    }
}

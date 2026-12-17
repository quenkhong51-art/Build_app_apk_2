package io.octopus.mobile;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;

/**
 * Lịch chạy tự động: đặt báo thức (AlarmManager) cho từng lịch. Khi tới giờ, AlarmReceiver nổ →
 * mở app (nếu được) và chạy việc, đồng thời hiện thông báo để người dùng chạm vào mở app chạy việc.
 *
 * Giới hạn Android: không thể chắc chắn chạy ngầm hoàn toàn khi app đã bị xoá khỏi bộ nhớ; khi đó
 * lịch hiện dưới dạng thông báo, chạm vào sẽ mở app và chạy. App mở sẵn / có dịch vụ nền thì chạy ngay.
 */
class Scheduler {
    static final String ACTION = "io.octopus.mobile.ALARM";
    static final String PREF = "schedules";

    static AlarmManager am(Context c) {
        return (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
    }

    static PendingIntent pi(Context c, String id) {
        Intent i = new Intent(c, AlarmReceiver.class).setAction(ACTION).putExtra("id", id);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(c, id.hashCode(), i, flags);
    }

    /** Lưu danh sách lịch (JSON) và đặt lại toàn bộ báo thức. */
    static synchronized void sync(Context c, String json) {
        SharedPreferences sp = c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
        // huỷ báo thức của các lịch cũ
        try {
            JSONArray old = new JSONArray(sp.getString("list", "[]"));
            for (int i = 0; i < old.length(); i++) am(c).cancel(pi(c, old.getJSONObject(i).optString("id")));
        } catch (Exception ignored) {
        }
        String list = json == null ? "[]" : json;
        sp.edit().putString("list", list).apply();
        try {
            JSONArray arr = new JSONArray(list);
            for (int i = 0; i < arr.length(); i++) arm(c, arr.getJSONObject(i));
        } catch (Exception ignored) {
        }
    }

    static JSONObject find(Context c, String id) {
        try {
            JSONArray arr = new JSONArray(c.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("list", "[]"));
            for (int i = 0; i < arr.length(); i++) if (arr.getJSONObject(i).optString("id").equals(id)) return arr.getJSONObject(i);
        } catch (Exception ignored) {
        }
        return null;
    }

    /** Thời điểm nổ tiếp theo (ms) cho một lịch, hoặc 0 nếu không còn (once đã qua). */
    static long nextFire(JSONObject s, long now) {
        String type = s.optString("type");
        if ("interval".equals(type)) {
            long every = Math.max(15, s.optLong("everyMin", 60)) * 60000L;
            return now + every;
        }
        if ("once".equals(type)) {
            long at = s.optLong("at", 0);
            return at > now ? at : 0;
        }
        if ("daily".equals(type)) {
            Calendar cal = Calendar.getInstance();
            cal.setTimeInMillis(now);
            cal.set(Calendar.HOUR_OF_DAY, s.optInt("hh", 7));
            cal.set(Calendar.MINUTE, s.optInt("mm", 0));
            cal.set(Calendar.SECOND, 0);
            cal.set(Calendar.MILLISECOND, 0);
            if (cal.getTimeInMillis() <= now) cal.add(Calendar.DAY_OF_YEAR, 1);
            // bản 232: chỉ một số ngày trong tuần (1=Thứ 2 … 7=Chủ nhật)
            JSONArray days = s.optJSONArray("days");
            if (days != null && days.length() > 0) {
                for (int k = 0; k < 8; k++) {
                    int dow = cal.get(Calendar.DAY_OF_WEEK);            // 1=CN … 7=T7
                    int d = dow == Calendar.SUNDAY ? 7 : dow - 1;       // → 1=T2 … 7=CN
                    boolean ok = false;
                    for (int i = 0; i < days.length(); i++) if (days.optInt(i) == d) ok = true;
                    if (ok) break;
                    cal.add(Calendar.DAY_OF_YEAR, 1);
                }
            }
            return cal.getTimeInMillis();
        }
        return 0;
    }

    static void arm(Context c, JSONObject s) {
        if (!s.optBoolean("enabled", true)) return;
        long at = nextFire(s, System.currentTimeMillis());
        if (at <= 0) return;
        try {
            AlarmManager a = am(c);
            boolean exact = true;
            if (android.os.Build.VERSION.SDK_INT >= 31) exact = a.canScheduleExactAlarms();
            if (exact) a.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi(c, s.optString("id")));
            else a.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi(c, s.optString("id")));
        } catch (Exception ignored) {
        }
    }

    /** Sau khi một lịch nổ: đặt lại lần kế (daily/interval), và xoá nếu là 'once'. */
    static synchronized void reschedule(Context c, String id) {
        SharedPreferences sp = c.getSharedPreferences(PREF, Context.MODE_PRIVATE);
        try {
            JSONArray arr = new JSONArray(sp.getString("list", "[]"));
            JSONArray out = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject s = arr.getJSONObject(i);
                if (s.optString("id").equals(id)) {
                    if ("once".equals(s.optString("type"))) continue;   // bỏ lịch một-lần đã chạy
                    arm(c, s);
                }
                out.put(s);
            }
            sp.edit().putString("list", out.toString()).apply();
        } catch (Exception ignored) {
        }
    }

    /** bản 232: máy khởi động lại → Android xoá mọi báo thức; đặt lại theo danh sách đã lưu. */
    public static class BootReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent intent) {
            String a = intent == null ? null : intent.getAction();
            if (!Intent.ACTION_BOOT_COMPLETED.equals(a) && !"android.intent.action.MY_PACKAGE_REPLACED".equals(a)) return;
            try { sync(c, c.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString("list", "[]")); } catch (Exception ignored) { }
        }
    }

    public static class AlarmReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context c, Intent intent) {
            String id = intent.getStringExtra("id");
            if (id == null) return;
            I18n.ensure(c);
            JSONObject s = find(c, id);
            if (s == null) return;
            String name = s.optString("name", "Lịch"), prompt = s.optString("prompt", "");

            // mở app chạy việc: nếu app đang sống sẽ chạy ngay; nếu không, thông báo để người dùng chạm mở
            Intent run = new Intent(c, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    .putExtra("sched_name", name).putExtra("sched_prompt", prompt).putExtra("sched_id", id);
            // Android 10+ chặn mở Activity từ nền (không ném lỗi) → không thể chắc đã mở; chạm thông báo để chạy
            try { c.startActivity(run); } catch (Exception ignored) { }
            // kèm thông báo (chạm để mở app và chạy nếu chưa mở được) — bỏ qua khi app đang mở trên màn hình (đã chạy ngay)
            if (!MainActivity.FG) try {
                android.app.NotificationManager nm = (android.app.NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    String ch = "octopus-alerts";
                    if (android.os.Build.VERSION.SDK_INT >= 26)
                        nm.createNotificationChannel(new android.app.NotificationChannel(ch, I18n.t("Octopus thông báo"), android.app.NotificationManager.IMPORTANCE_HIGH));
                    PendingIntent tap = PendingIntent.getActivity(c, id.hashCode() + 1, run,
                            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
                    android.app.Notification n = new android.app.Notification.Builder(c, ch)
                            .setSmallIcon(android.R.drawable.ic_popup_reminder)
                            .setContentTitle("⏰ " + name)
                            .setContentText(I18n.t("Chạm để Octopus chạy việc này"))
                            .setAutoCancel(true).setContentIntent(tap).build();
                    nm.notify(id.hashCode(), n);
                }
            } catch (Exception ignored) {
            }
            reschedule(c, id);
        }
    }
}

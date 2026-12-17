package io.octopus.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/** Dịch vụ tiền cảnh giữ app sống khi agent đang chạy (để lệnh Linux / gọi mô hình không bị Android dừng giữa chừng). */
public class KeepAliveService extends Service {
    static final String CH = "octopus_work";

    static void set(Context c, boolean on) {
        Intent i = new Intent(c, KeepAliveService.class);
        try {
            if (!on) c.stopService(i);
            else if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (Exception ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        I18n.ensure(this);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.createNotificationChannel(new NotificationChannel(CH, I18n.t("Octopus đang làm việc"), NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, CH);
        } else {
            b = new Notification.Builder(this);
        }
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        Notification n = b.setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle(I18n.t("Octopus đang làm việc"))
                .setContentText(I18n.t("Agent đang chạy — chạm để mở"))
                .setContentIntent(pi)
                .setOngoing(true)
                .build();
        try { startForeground(41, n); } catch (Exception ignored) {}
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

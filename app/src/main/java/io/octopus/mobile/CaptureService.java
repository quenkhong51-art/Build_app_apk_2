package io.octopus.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

/**
 * Dịch vụ tiền cảnh RIÊNG loại mediaProjection — giữ quyền chụp màn hình SỐNG khi Octopus ra NỀN
 * (Android 14 sẽ DỪNG MediaProjection nếu không có FGS loại này). Tách riêng khỏi KeepAliveService
 * để KHÔNG bao giờ chạy loại mediaProjection lúc chưa có quyền (tránh crash "startForeground").
 * Chỉ bật khi người dùng ĐÃ cấp quyền chụp; tắt khi thu hồi.
 */
public class CaptureService extends Service {
    static final String CH = "octopus_cap";

    static void start(Context c) {
        try {
            Intent i = new Intent(c, CaptureService.class);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (Exception ignored) {
        }
    }

    static void stop(Context c) {
        try { c.stopService(new Intent(c, CaptureService.class)); } catch (Exception ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        I18n.ensure(this);
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null) nm.createNotificationChannel(new NotificationChannel(CH, I18n.t("Octopus — chụp màn hình"), NotificationManager.IMPORTANCE_LOW));
            b = new Notification.Builder(this, CH);
        } else {
            b = new Notification.Builder(this);
        }
        PendingIntent pi = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        Notification n = b.setSmallIcon(android.R.drawable.ic_menu_camera)
                .setContentTitle(I18n.t("Octopus có thể chụp màn hình"))
                .setContentText(I18n.t("Đang giữ quyền chụp để điều khiển — chạm để mở"))
                .setContentIntent(pi)
                .setOngoing(true)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 29)
                startForeground(42, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            else
                startForeground(42, n);
        } catch (Exception e) {
            // Nếu hệ thống từ chối → DỪNG service ngay để không bị watchdog giết tiến trình.
            try { if (Build.VERSION.SDK_INT >= 24) stopForeground(Service.STOP_FOREGROUND_REMOVE); else stopForeground(true); } catch (Exception ignored) {}
            try { stopSelf(); } catch (Exception ignored) {}
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}

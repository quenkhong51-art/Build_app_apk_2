package io.octopus.mobile;

import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.WindowManager;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Chụp màn hình bằng MediaProjection — KHÔNG cần root. Người dùng cấp quyền một lần (hộp hệ thống),
 * sau đó agent chụp được ảnh toàn màn hình. targetSdk 28 nên không vướng ràng buộc
 * foreground-service-type của Android 14. Chụp chỉ hoạt động khi người dùng bật năng lực này trong app.
 */
class ScreenCap {
    private final MainActivity act;
    private int resultCode;
    private Intent resultData;
    private MediaProjection proj;
    private ImageReader reader;
    private VirtualDisplay vd;
    private HandlerThread thread;
    private Handler handler;
    private int capW, capH, capDpi;

    ScreenCap(MainActivity a) { act = a; }

    synchronized boolean hasPermission() { return resultData != null; }

    synchronized void setToken(int code, Intent data) {
        resultCode = code; resultData = data;
        teardown();   // token mới → dựng lại phiên chiếu khi chụp lần tới
    }

    synchronized void revoke() { resultData = null; teardown(); try { CaptureService.stop(act); } catch (Exception ignored) {} }

    private void teardown() {
        try { if (vd != null) vd.release(); } catch (Exception ignored) {}
        try { if (reader != null) reader.close(); } catch (Exception ignored) {}
        try { if (proj != null) proj.stop(); } catch (Exception ignored) {}
        vd = null; reader = null; proj = null;
    }

    private boolean ensure() {
        if (resultData == null) return false;
        MediaProjectionManager mpm = (MediaProjectionManager) act.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mpm == null) return false;
        // ĐỌC kích thước màn hình THẬT THEO HƯỚNG HIỆN TẠI.
        // Activity Octopus chạy NỀN bị đóng băng cấu hình (luôn báo DỌC) → ƯU TIÊN lấy từ A11yService (Service sống, đúng hướng game xoay ngang).
        WindowManager wm = (WindowManager) act.getSystemService(Context.WINDOW_SERVICE);
        DisplayMetrics dm = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(dm);
        int w = dm.widthPixels, h = dm.heightPixels, dpi = dm.densityDpi;
        int[] live = A11yService.realSize();
        if (live != null && live[0] > 0 && live[1] > 0) { w = live[0]; h = live[1]; }   // hướng SỐNG từ dịch vụ Trợ năng
        // Phiên cũ còn dùng được VÀ kích thước/hướng KHÔNG đổi → dùng lại
        if (vd != null && reader != null && proj != null && w == capW && h == capH) return true;
        // Đổi hướng (vd game xoay NGANG) hoặc đổi cỡ → bỏ VirtualDisplay/ImageReader cũ, dựng lại cho KHỚP
        if (w != capW || h != capH) {
            try { if (vd != null) vd.release(); } catch (Exception ignored) {}
            try { if (reader != null) reader.close(); } catch (Exception ignored) {}
            vd = null; reader = null;
        }
        capW = w; capH = h; capDpi = dpi;
        if (thread == null) { thread = new HandlerThread("octocap"); thread.start(); handler = new Handler(thread.getLooper()); }
        if (proj == null) {   // chỉ lấy MediaProjection MỘT lần cho mỗi token (giữ sống khi chỉ đổi hướng)
            proj = mpm.getMediaProjection(resultCode, resultData);
            if (proj == null) return false;
            try { proj.registerCallback(new MediaProjection.Callback() {
                @Override public void onStop() { synchronized (ScreenCap.this) { teardown(); } }
            }, handler); } catch (Exception ignored) {}
        }
        reader = ImageReader.newInstance(capW, capH, android.graphics.PixelFormat.RGBA_8888, 2);
        vd = proj.createVirtualDisplay("octocap", capW, capH, capDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, handler);
        try { Thread.sleep(130); } catch (InterruptedException ignored) {}   // chờ luồng mirror cho ra khung THẬT đầu tiên (khỏi dính khung đen) khi vừa dựng lại
        return vd != null;
    }

    /** Chụp một khung, downscale, trả JSON {ok, image(base64 JPEG), w, h} hoặc {ok:false,error}. */
    String capture(int scalePct) {
        JSONObject o = new JSONObject();
        try {
            if (resultData == null) { o.put("ok", false); o.put("error", "Chưa cấp quyền chụp màn hình."); return o.toString(); }
            Bitmap bmp = null;
            act.suppressOverlay(true);                 // ẩn bong bóng nổi để không dính vào ảnh
            try {
                try { Thread.sleep(240); } catch (InterruptedException ignored) {}   // chờ luồng mirror cập nhật (bỏ bong bóng khỏi khung) — suppressOverlay đã CHẶN tới khi ẩn xong
                synchronized (this) {
                    if (!ensure()) { o.put("ok", false); o.put("error", "Không khởi tạo được phiên chiếu màn hình."); return o.toString(); }
                    bmp = grabFrame(1800);
                }
            } finally {
                act.suppressOverlay(false);            // hiện lại bong bóng sau khi chụp
            }
            if (bmp == null) { o.put("ok", false); o.put("error", "Không lấy được khung hình (thử lại)."); return o.toString(); }
            int ow = bmp.getWidth(), oh = bmp.getHeight();
            int pct = scalePct <= 0 ? 60 : Math.min(100, scalePct);
            int maxDim = 1280;   // trần cạnh dài để ảnh nhẹ cho model
            float s = pct / 100f;
            if (Math.max(ow, oh) * s > maxDim) s = maxDim / (float) Math.max(ow, oh);
            if (s < 1f) {
                Bitmap sc = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(ow * s)), Math.max(1, Math.round(oh * s)), true);
                if (sc != bmp) { bmp.recycle(); bmp = sc; }
            }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, 72, baos);
            String b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP);
            o.put("ok", true); o.put("image", b64); o.put("w", bmp.getWidth()); o.put("h", bmp.getHeight());
            o.put("rw", capW); o.put("rh", capH);   // kích thước màn hình THẬT (để agent quy đổi toạ độ chạm)
            bmp.recycle();
        } catch (Exception e) {
            try { o.put("ok", false); o.put("error", e.getMessage() == null ? e.toString() : e.getMessage()); } catch (Exception ignored) {}
        }
        return o.toString();
    }

    /** Chờ một khung MỚI (sinh ra SAU khi bong bóng đã gỡ) rồi dựng Bitmap (gọi trong synchronized). */
    private Bitmap grabFrame(int timeoutMs) {
        // 1) DỌN hết khung CŨ còn trong bộ đệm (có thể là khung chụp TRƯỚC khi gỡ bong bóng → còn dính bong bóng).
        //    Giữ khung mới nhất làm dự phòng cho màn TĨNH (đã sau ~240ms kể từ lúc gỡ nên cũng đã sạch bong bóng).
        Bitmap cand = null;
        try {
            Image old; int g = 0;
            while ((old = reader.acquireLatestImage()) != null) {
                Bitmap b = toBitmap(old); old.close();
                if (cand != null) cand.recycle();
                cand = b;
                if (++g > 8) break;
            }
        } catch (Exception ignored) {}
        // 2) Chờ một khung MỚI TINH sinh ra sau khi đã dọn (game luôn sinh khung → tới ngay, chắc chắn không còn bong bóng).
        final Bitmap[] holder = new Bitmap[1];
        final CountDownLatch latch = new CountDownLatch(1);
        reader.setOnImageAvailableListener(r -> {
            Image img = null;
            try {
                img = r.acquireLatestImage();
                if (img == null) return;
                if (holder[0] == null) { holder[0] = toBitmap(img); latch.countDown(); }
            } catch (Exception ignored) {
            } finally { if (img != null) try { img.close(); } catch (Exception ignored) {} }
        }, handler);
        try { latch.await(timeoutMs, TimeUnit.MILLISECONDS); } catch (InterruptedException ignored) {}
        reader.setOnImageAvailableListener(null, handler);
        if (holder[0] != null) { if (cand != null) cand.recycle(); return holder[0]; }
        return cand;   // màn TĨNH không sinh khung mới → dùng khung mới nhất đã dọn
    }

    private Bitmap toBitmap(Image image) {
        Image.Plane[] planes = image.getPlanes();
        ByteBuffer buffer = planes[0].getBuffer();
        int pixelStride = planes[0].getPixelStride();
        int rowStride = planes[0].getRowStride();
        int w = image.getWidth(), h = image.getHeight();
        int rowPadding = rowStride - pixelStride * w;
        Bitmap bmp = Bitmap.createBitmap(w + rowPadding / pixelStride, h, Bitmap.Config.ARGB_8888);
        bmp.copyPixelsFromBuffer(buffer);
        if (rowPadding == 0) return bmp;
        Bitmap cropped = Bitmap.createBitmap(bmp, 0, 0, w, h);
        bmp.recycle();
        return cropped;
    }
}

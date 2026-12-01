package com.pauolive.jarvischats;

import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import androidx.core.app.NotificationCompat;
import org.json.JSONObject;

/** «Tu IA ha terminado»: notificación por chat (la siguiente del mismo chat sustituye a la anterior). */
final class Avisos {
    private Avisos() {}
    static final String CANAL_FIN = "jarvis_fin";
    static final String EXTRA_CHAT = "jc_chat";
    static volatile String chatPendiente = null;

    /** Hay una APK más nueva publicada: notificación «Nueva versión de Jarvis» (una vez por versión). */
    static void version(Context c, JSONObject j) {
        if (MovilService.ES_CONTROL) { j = j.optJSONObject("control"); if (j == null) return; }
        long nueva = j.optLong("versionCode", 0);
        String url = j.optString("url", "");
        long mia;
        try {
            android.content.pm.PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            mia = android.os.Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return; }
        android.content.SharedPreferences p = MovilService.prefs(c);
        if (nueva <= mia || !url.startsWith("https://") || p.getLong("versionAvisada", 0) >= nueva) return;
        if (!Permisos.tiene(c, Permisos.avisos())) return;
        MovilService.crearCanales(c);
        Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent pi = PendingIntent.getActivity(c, 7310, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, MovilService.CANAL_AVISOS)
            .setSmallIcon(R.drawable.ic_noti_jarvis)
            .setContentTitle("Nueva versión de Jarvis")
            .setContentText("Toca para descargarla e instalarla (" + j.optString("versionName") + ")")
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(pi);
        try {
            ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).notify("version", 1, b.build());
            p.edit().putLong("versionAvisada", nueva).apply();
        } catch (Exception ignored) {}
    }

    static void fin(Context c, JSONObject j) {
        if (!MovilService.avisos(c)) return;
        if (MainActivity.visible) return;   // estás mirando la app: ya lo ves
        if (!Permisos.tiene(c, Permisos.avisos())) return;
        String chat = j.optString("chat");
        String titulo = j.optString("titulo", "Chat");
        String texto = j.optString("texto", "Ha terminado.");
        boolean ok = j.optBoolean("ok", true);
        MovilService.crearCanales(c);
        Intent i = new Intent(c, MainActivity.class)
            .putExtra(EXTRA_CHAT, chat)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, chat.hashCode(), i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CANAL_FIN)
            .setSmallIcon(R.drawable.ic_noti_jarvis)
            .setContentTitle((ok ? "✓ " : "⚠ ") + titulo)
            .setContentText(texto)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(texto))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setGroup("jarvis_fin")
            .setContentIntent(pi);
        try {
            ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).notify("fin:" + chat, 1, b.build());
        } catch (Exception ignored) {}
    }
}

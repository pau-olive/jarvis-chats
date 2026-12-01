package com.pauolive.jarvischats;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

/** Qué puede hacer ya la app en este móvil (lo enseña Ajustes y lo ven las IAs con `movil info`). */
public class Permisos {
    static final String[] SMS = {Manifest.permission.READ_SMS, Manifest.permission.SEND_SMS, Manifest.permission.RECEIVE_SMS};
    static final String[] CONTACTOS = {Manifest.permission.READ_CONTACTS};
    static final String[] CALENDARIO = {Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR};
    static final String[] UBICACION = {Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION};

    static String[] llamadas() {
        return Build.VERSION.SDK_INT >= 26
            ? new String[]{Manifest.permission.READ_CALL_LOG, Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE, Manifest.permission.ANSWER_PHONE_CALLS}
            : new String[]{Manifest.permission.READ_CALL_LOG, Manifest.permission.CALL_PHONE, Manifest.permission.READ_PHONE_STATE};
    }

    static String[] avisos() {
        return Build.VERSION.SDK_INT >= 33 ? new String[]{Manifest.permission.POST_NOTIFICATIONS} : new String[0];
    }

    static String[] fotos() {
        return Build.VERSION.SDK_INT >= 33
            ? new String[]{Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO}
            : new String[]{Manifest.permission.READ_EXTERNAL_STORAGE};
    }

    static boolean tiene(Context c, String... ps) {
        for (String p : ps) if (ContextCompat.checkSelfPermission(c, p) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }

    static boolean accesibilidad(Context c) {
        if (Accesibilidad.yo != null) return true;
        String s = Settings.Secure.getString(c.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        return s != null && s.contains(new ComponentName(c, Accesibilidad.class).flattenToString());
    }

    static boolean archivos(Context c) {
        if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager();
        return tiene(c, Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE);
    }

    static JSONObject estado(Context c) {
        JSONObject o = new JSONObject();
        try {
            o.put("avisos", tiene(c, avisos()));
            o.put("accesibilidad", accesibilidad(c));
            o.put("notificaciones", NotificationManagerCompat.getEnabledListenerPackages(c).contains(c.getPackageName()));
            o.put("sms", tiene(c, SMS));
            o.put("llamadas", tiene(c, llamadas()));
            o.put("contactos", tiene(c, CONTACTOS));
            o.put("calendario", tiene(c, CALENDARIO));
            o.put("ubicacion", tiene(c, UBICACION));
            o.put("ubicacion_siempre", Build.VERSION.SDK_INT < 29 || tiene(c, Manifest.permission.ACCESS_BACKGROUND_LOCATION));
            o.put("archivos", archivos(c));
            o.put("fotos", tiene(c, fotos()) || archivos(c));
            o.put("superposicion", Build.VERSION.SDK_INT < 23 || Settings.canDrawOverlays(c));
            o.put("ajustes_sistema", Build.VERSION.SDK_INT < 23 || Settings.System.canWrite(c));
            o.put("no_molestar", ((android.app.NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).isNotificationPolicyAccessGranted());
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            o.put("bateria", Build.VERSION.SDK_INT < 23 || pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        } catch (Exception ignored) {}
        return o;
    }
}

package com.pauolive.jarvischats;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;
import androidx.core.content.ContextCompat;
import org.json.JSONObject;

/** App «Jarvis» normal: solo avisos y batería. El control del móvil vive en la app aparte «Jarvis Control». */
public class Permisos {
    static final String[] SMS = {};
    static final String[] CONTACTOS = {};
    static final String[] CALENDARIO = {};
    static final String[] UBICACION = {};
    static String[] llamadas() { return new String[0]; }
    static String[] fotos() { return new String[0]; }
    static String[] avisos() {
        return Build.VERSION.SDK_INT >= 33 ? new String[]{Manifest.permission.POST_NOTIFICATIONS} : new String[0];
    }
    static boolean tiene(Context c, String... ps) {
        for (String p : ps) if (ContextCompat.checkSelfPermission(c, p) != PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }
    static JSONObject estado(Context c) {
        JSONObject o = new JSONObject();
        try {
            o.put("avisos", tiene(c, avisos()));
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            o.put("bateria", Build.VERSION.SDK_INT < 23 || pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        } catch (Exception ignored) {}
        return o;
    }
}

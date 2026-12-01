package com.pauolive.jarvischats;

import android.app.Notification;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.Iterator;
import java.util.Locale;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONObject;

/** Lee las notificaciones (y guarda las últimas 300 aunque se quiten) para que las IAs las vean y respondan. */
public class Notificaciones extends NotificationListenerService {
    static volatile Notificaciones yo;
    static final ArrayDeque<JSONObject> historial = new ArrayDeque<>();

    @Override public void onListenerConnected() { yo = this; MovilService.arrancar(this); }

    @Override public void onListenerDisconnected() { yo = null; }

    @Override public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null || getPackageName().equals(sbn.getPackageName())) return;
        try {
            JSONObject d = describir(this, sbn);
            if (d.optString("titulo").isEmpty() && d.optString("texto").isEmpty()) return;
            synchronized (historial) {
                // la misma notificación se actualiza muchas veces (progreso, «escribiendo…»): solo cuenta si cambia el texto
                for (Iterator<JSONObject> it = historial.iterator(); it.hasNext(); ) {
                    JSONObject o = it.next();
                    if (o.optString("clave").equals(d.optString("clave")) && o.optString("texto").equals(d.optString("texto"))) it.remove();
                }
                historial.addLast(d);
                while (historial.size() > 300) historial.removeFirst();
            }
        } catch (Exception ignored) {}
    }

    static String hora(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.ROOT);
        f.setTimeZone(TimeZone.getTimeZone("Europe/Madrid"));
        return f.format(new Date(ms));
    }

    static String etiqueta(android.content.Context c, String pkg) {
        try {
            PackageManager pm = c.getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (Exception e) { return pkg; }
    }

    static JSONObject describir(android.content.Context c, StatusBarNotification sbn) throws Exception {
        Notification n = sbn.getNotification();
        Bundle x = n.extras;
        JSONObject d = new JSONObject();
        d.put("clave", sbn.getKey());
        d.put("app", etiqueta(c, sbn.getPackageName()));
        d.put("paquete", sbn.getPackageName());
        d.put("hora", hora(sbn.getPostTime()));
        d.put("titulo", str(x.getCharSequence(Notification.EXTRA_TITLE)));
        String big = str(x.getCharSequence(Notification.EXTRA_BIG_TEXT));
        d.put("texto", !big.isEmpty() ? big : str(x.getCharSequence(Notification.EXTRA_TEXT)));
        String sub = str(x.getCharSequence(Notification.EXTRA_SUB_TEXT));
        if (!sub.isEmpty()) d.put("subtexto", sub);
        Parcelable[] msgs = x.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (msgs != null && msgs.length > 0) {
            JSONArray m = new JSONArray();
            for (int i = Math.max(0, msgs.length - 15); i < msgs.length; i++) {
                if (!(msgs[i] instanceof Bundle)) continue;
                Bundle b = (Bundle) msgs[i];
                String quien = str(b.getCharSequence("sender"));
                m.put((quien.isEmpty() ? "" : quien + ": ") + str(b.getCharSequence("text")));
            }
            d.put("mensajes", m);
        }
        if (n.actions != null && n.actions.length > 0) {
            JSONArray a = new JSONArray();
            for (Notification.Action ac : n.actions) {
                JSONObject o = new JSONObject().put("titulo", str(ac.title));
                if (ac.getRemoteInputs() != null && ac.getRemoteInputs().length > 0) o.put("permite_responder", true);
                a.put(o);
            }
            d.put("acciones", a);
        }
        if ((n.flags & Notification.FLAG_ONGOING_EVENT) != 0) d.put("fija", true);
        return d;
    }

    static String str(CharSequence s) { return s == null ? "" : s.toString(); }
}

package com.pauolive.jarvischats;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.net.URLEncoder;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import org.json.JSONObject;

/**
 * El móvil como «un dispositivo más» para las IAs de Jarvis Chats.
 *
 * Servicio en primer plano con un WebSocket permanente a /api/movil/ws del servidor de casa. Recibe
 * {type:'cmd', id, cmd, args}, lo ejecuta en Comandos y contesta {type:'res', id, ok, data|error}.
 * Se reconecta solo (con espera creciente, y al instante cuando vuelve la red), arranca al encender el móvil
 * (Arranque) y lo relanzan también los servicios de accesibilidad y notificaciones si el sistema lo mata.
 * Se pausa desde su notificación («Pausar») o desde Ajustes de la app.
 */
public class MovilService extends Service {
    private static final String TAG = "JcMovil";
    static final String CANAL = "jarvis_movil";
    static final String CANAL_AVISOS = "jarvis_avisos";
    static final int NOTI_ID = 7301;
    static final String PAUSAR = "com.pauolive.jarvischats.PAUSAR";

    static volatile MovilService instancia;
    static volatile boolean conectado = false;
    static volatile String ultimoError = "";

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private OkHttpClient http;
    private WebSocket ws;
    private int intentos = 0;
    private volatile boolean parado = false;
    private ConnectivityManager.NetworkCallback redCb;
    private final Runnable reconectar = this::conectar;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("JcMovil", MODE_PRIVATE); }

    /** El servicio corre si hay sesión y está activado el control del móvil o los avisos (avisos: sí por defecto). */
    static boolean activo(Context c) {
        SharedPreferences p = prefs(c);
        return !p.getString("token", "").isEmpty() && (control(c) || avisos(c));
    }

    /** Las IAs pueden usar el móvil (si no, solo llegan avisos). */
    static final boolean ES_CONTROL = "control".equals(BuildConfig.FLAVOR);

    static boolean control(Context c) { return ES_CONTROL && prefs(c).getBoolean("activo", true); }

    /** Los avisos los da la app normal; Jarvis Control no los repite (salvo que se active a mano). */
    static boolean avisos(Context c) { return prefs(c).getBoolean("avisos", !ES_CONTROL); }

    static void arrancar(Context c) {
        if (!activo(c)) return;
        try { ContextCompat.startForegroundService(c, new Intent(c, MovilService.class)); }
        catch (Exception e) { Log.w(TAG, "no se pudo arrancar el servicio", e); }
    }

    static String dispositivo() {
        String n = (Build.MANUFACTURER + "-" + Build.MODEL).replaceAll("[^A-Za-z0-9.-]+", "-") + (ES_CONTROL ? "-control" : "");
        return n.length() > 60 ? n.substring(0, 60) : n;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instancia = this;
        crearCanales(this);
        try {
            int tipo = Build.VERSION.SDK_INT >= 34 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : 0;
            ServiceCompat.startForeground(this, NOTI_ID, noti("Conectando con el servidor…"), tipo);
        } catch (Exception e) {
            Log.w(TAG, "startForeground falló", e);
        }
        http = new OkHttpClient.Builder()
            .pingInterval(25, TimeUnit.SECONDS)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build();
        registrarRed();
        conectar();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && PAUSAR.equals(intent.getAction())) {
            prefs(this).edit().putBoolean("activo", false).putBoolean("avisos", false).apply();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!activo(this)) { stopSelf(); return START_NOT_STICKY; }
        if (ws == null) { intentos = 0; main.removeCallbacks(reconectar); conectar(); }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        parado = true;
        instancia = null;
        conectado = false;
        main.removeCallbacksAndMessages(null);
        try { if (ws != null) ws.close(1000, "pausado"); } catch (Exception ignored) {}
        ws = null;
        if (redCb != null) {
            try { ((ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE)).unregisterNetworkCallback(redCb); } catch (Exception ignored) {}
        }
        pool.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    // ---------- conexión ----------

    private synchronized void conectar() {
        if (parado || ws != null) return;
        if (!activo(this)) { stopSelf(); return; }
        String tok = prefs(this).getString("token", "");
        String url;
        try {
            url = ActualizadorPlugin.SERVIDOR + "/api/movil/ws?token=" + URLEncoder.encode(tok, "UTF-8")
                + "&dispositivo=" + URLEncoder.encode(dispositivo(), "UTF-8");
        } catch (Exception e) { return; }
        ws = http.newWebSocket(new Request.Builder().url(url).build(), new Oyente());
    }

    private synchronized void perdida(WebSocket cual, String motivo, boolean tokenMalo) {
        if (cual != ws) return;
        ws = null;
        conectado = false;
        ultimoError = motivo;
        if (parado) return;
        long[] esperas = {1, 2, 4, 8, 15, 30, 60};
        long s = tokenMalo ? 300 : esperas[Math.min(intentos, esperas.length - 1)];
        intentos++;
        actualizarNoti(tokenMalo ? "La sesión caducó: abre Jarvis y vuelve a entrar" : "Sin conexión, reintentando…");
        main.removeCallbacks(reconectar);
        main.postDelayed(reconectar, s * 1000);
    }

    private void registrarRed() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            redCb = new ConnectivityManager.NetworkCallback() {
                @Override public void onAvailable(Network n) {
                    // vuelve la red: reconectar ya, sin esperar al temporizador
                    main.post(() -> { if (ws == null && !parado) { intentos = 0; main.removeCallbacks(reconectar); conectar(); } });
                }
            };
            cm.registerDefaultNetworkCallback(redCb);
        } catch (Exception e) { Log.w(TAG, "sin callback de red", e); }
    }

    private class Oyente extends WebSocketListener {
        @Override public void onOpen(WebSocket w, Response r) {
            intentos = 0;
            conectado = true;
            ultimoError = "";
            try {
                JSONObject info = new JSONObject();
                info.put("nombre", Build.MANUFACTURER + " " + Build.MODEL);
                info.put("android", Build.VERSION.RELEASE);
                info.put("sdk", Build.VERSION.SDK_INT);
                info.put("permisos", Permisos.estado(MovilService.this));
                info.put("control", control(MovilService.this));
                w.send(new JSONObject().put("type", "hola").put("info", info).toString());
            } catch (Exception ignored) {}
            actualizarNoti(textoConectado());
        }

        @Override public void onMessage(WebSocket w, String texto) {
            final JSONObject j;
            try { j = new JSONObject(texto); } catch (Exception e) { return; }
            if ("aviso".equals(j.optString("type"))) { Avisos.fin(MovilService.this, j); return; }
            if ("version".equals(j.optString("type"))) { Avisos.version(MovilService.this, j); return; }
            if (!"cmd".equals(j.optString("type"))) return;
            final String id = j.optString("id");
            final String cmd = j.optString("cmd");
            final JSONObject args = j.optJSONObject("args") != null ? j.optJSONObject("args") : new JSONObject();
            pool.execute(() -> {
                JSONObject res = new JSONObject();
                try {
                    res.put("type", "res").put("id", id);
                    if (!control(MovilService.this)) throw new Exception("Pau tiene desactivado que las IAs usen su móvil (Jarvis → Ajustes → «Este móvil para tus IAs»).");
                    Object data = Comandos.ejecutar(MovilService.this, cmd, args);
                    res.put("ok", true).put("data", data == null ? JSONObject.NULL : data);
                } catch (Throwable e) {
                    try { res.put("ok", false).put("error", e.getMessage() != null ? e.getMessage() : e.toString()); } catch (Exception ignored) {}
                    Log.w(TAG, "comando " + cmd + " falló", e);
                }
                if (!w.send(res.toString())) Log.w(TAG, "no se pudo devolver el resultado de " + cmd);
            });
        }

        @Override public void onClosing(WebSocket w, int code, String reason) { w.close(1000, null); }

        @Override public void onClosed(WebSocket w, int code, String reason) { perdida(w, "cerrado " + code, code == 4401); }

        @Override public void onFailure(WebSocket w, Throwable t, Response r) {
            perdida(w, t != null ? String.valueOf(t.getMessage()) : "fallo", r != null && r.code() == 401);
        }
    }

    String textoConectado() {
        return control(this) ? "Conectado: tus IAs pueden usar este móvil" : "Conectado: te aviso cuando tus IAs terminen";
    }

    /** Ajustes cambió control/avisos: se lo cuenta al servidor sin reconectar. */
    static void refrescar(Context c) {
        MovilService s = instancia;
        if (!activo(c)) { c.stopService(new Intent(c, MovilService.class)); return; }
        if (s == null) { arrancar(c); return; }
        try {
            if (s.ws != null) s.ws.send(new JSONObject().put("type", "estado").put("info", new JSONObject().put("control", control(c)).put("permisos", Permisos.estado(c))).toString());
        } catch (Exception ignored) {}
        if (conectado) s.actualizarNoti(s.textoConectado());
    }

    // ---------- notificaciones ----------

    static void crearCanales(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CANAL, "Conexión con tus IAs", NotificationManager.IMPORTANCE_MIN);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);
        NotificationChannel av = new NotificationChannel(CANAL_AVISOS, "Avisos de tus IAs", NotificationManager.IMPORTANCE_HIGH);
        nm.createNotificationChannel(av);
        NotificationChannel fin = new NotificationChannel(Avisos.CANAL_FIN, "Tarea terminada", NotificationManager.IMPORTANCE_HIGH);
        fin.setDescription("Cuando una IA acaba de responder en un chat");
        nm.createNotificationChannel(fin);
    }

    static PendingIntent abrirApp(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification noti(String texto) {
        PendingIntent pausar = PendingIntent.getService(this, 1, new Intent(this, MovilService.class).setAction(PAUSAR),
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CANAL)
            .setSmallIcon(R.drawable.ic_noti_jarvis)
            .setContentTitle(ES_CONTROL ? "Jarvis Control" : "Jarvis")
            .setContentText(texto)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(abrirApp(this))
            .addAction(0, "Pausar", pausar)
            .build();
    }

    void actualizarNoti(String texto) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            nm.notify(NOTI_ID, noti(texto));
        } catch (Exception ignored) {}
    }

    /** Lo que se está haciendo ahora (para que Pau lo vea en la notificación). */
    static void actividad(String que) {
        MovilService s = instancia;
        if (s != null && conectado) s.actualizarNoti("Tu IA: " + que);
    }
}

package com.pauolive.jarvischats;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.annotation.SuppressLint;
import android.app.ActivityOptions;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraManager;
import android.hardware.display.DisplayManager;
import android.location.Location;
import android.location.LocationManager;
import android.media.AudioManager;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.StatFs;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.AlarmClock;
import android.provider.CalendarContract;
import android.provider.CallLog;
import android.provider.ContactsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.service.notification.StatusBarNotification;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.telecom.TelecomManager;
import android.telephony.SmsManager;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.view.Display;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.text.Normalizer;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Todo lo que las IAs pueden hacer con el móvil (ver `movil ayuda` en el servidor).
 * Se ejecuta en un hilo de trabajo del MovilService: aquí se puede bloquear esperando (gestos, TTS, ubicación).
 * Devuelve un JSONObject (o lanza Exception con un mensaje claro para la IA).
 */
@SuppressLint({"MissingPermission", "NewApi"})
final class Comandos {
    private Comandos() {}

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    /** Nodos numerados de la última `pantalla`, para `tocar #n`. */
    private static final List<AccessibilityNodeInfo> ultimos = new ArrayList<>();

    static Object ejecutar(Context c, String cmd, JSONObject a) throws Exception {
        MovilService.actividad(cmd);
        switch (cmd) {
            case "info": return info(c);
            case "bateria": return bateria(c);
            case "pantalla": return pantalla(c, a.optBoolean("todo"));
            case "captura": return captura(c);
            case "tocar": return tocar(c, a, false);
            case "mantener": return tocar(c, a, true);
            case "deslizar": return deslizar(c, a);
            case "desplazar": return desplazar(c, a.optString("direccion", "abajo"));
            case "escribir": return escribir(a.optString("texto"), a.optBoolean("enviar"), a.optBoolean("anadir"));
            case "tecla": return tecla(c, a.optString("tecla"));
            case "despertar": return despertar(c);
            case "apps": return apps(c, a.optString("filtro"));
            case "abrir": return abrir(c, a.optString("app"));
            case "url": return url(c, a.optString("url"));
            case "notis": return notis(c, a.optBoolean("historial"), a.optInt("n", 50));
            case "noti_responder": return notiResponder(c, a.optString("clave"), a.optString("texto"));
            case "noti_abrir": return notiAbrir(c, a.optString("clave"));
            case "noti_quitar": return notiQuitar(a.optString("clave"));
            case "noti_accion": return notiAccion(c, a.optString("clave"), a.optString("accion"));
            case "sms": return sms(c, a.optString("filtro"), a.optInt("n", 30));
            case "sms_enviar": return smsEnviar(c, a.optString("numero"), a.optString("texto"));
            case "llamadas": return llamadas(c, a.optInt("n", 30));
            case "llamar": return llamar(c, a.optString("numero"));
            case "colgar": return colgar(c);
            case "contactos": return contactos(c, a.optString("filtro"));
            case "calendario": return calendario(c, a.optInt("dias", 7));
            case "evento": return evento(c, a);
            case "alarma": return alarma(c, a);
            case "temporizador": return temporizador(c, a);
            case "ubicacion": return ubicacion(c);
            case "archivos": return archivos(a.optString("ruta"));
            case "fotos": return fotos(c, a.optInt("n", 20));
            case "traer": return traer(c, a.optString("ruta"));
            case "poner": return poner(c, a);
            case "aviso": return aviso(c, a.optString("texto"), a.optString("titulo", "Jarvis"));
            case "hablar": return hablar(c, a.optString("texto"));
            case "vibrar": return vibrar(c, a.optInt("ms", 500));
            case "linterna": return linterna(c, a.optBoolean("on", true));
            case "volumen": return volumen(c, a.optInt("nivel", 50), a.optString("tipo", "musica"));
            case "brillo": return brillo(c, a.optInt("nivel", -1));
            case "no_molestar": return noMolestar(c, a.optString("modo", ""));
            case "musica": return musica(c, a.optString("accion", "pausa"));
            case "wifi": return wifi(c);
            case "bluetooth": return bluetooth(c);
            case "sensores": return sensores(c);
            case "ajustes": return ajustes(c, a.optString("pantalla", ""));
            case "portapapeles": return portapapeles(c, a.optString("texto"));
            case "shell": return shell(a.optString("comando"));
            default: throw new Exception("Comando desconocido: " + cmd + " (mira `movil ayuda`)");
        }
    }

    // ===================================================================== utilidades

    private static JSONObject ok(String texto) throws Exception { return new JSONObject().put("texto", texto); }

    private static String norm(String s) {
        if (s == null) return "";
        return Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT).trim();
    }

    private static String hora(long ms) { return Notificaciones.hora(ms); }

    private static void lanzar(Context c, Intent i) throws Exception {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { c.startActivity(i); }
        catch (Exception e) {
            // desde segundo plano Android puede bloquearlo: con el servicio de accesibilidad activo se permite
            throw new Exception("Android no dejó abrirlo desde segundo plano (" + e.getMessage() + "). Activa «Control del móvil» y «Mostrar sobre otras apps» en Ajustes de Jarvis.");
        }
    }

    private static Bundle opcionesSegundoPlano() {
        if (Build.VERSION.SDK_INT < 34) return null;
        ActivityOptions o = ActivityOptions.makeBasic();
        o.setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED);
        return o.toBundle();
    }

    private static void enviarPI(Context c, PendingIntent pi, Intent extra) throws Exception {
        if (Build.VERSION.SDK_INT >= 34) pi.send(c, 0, extra, null, null, null, opcionesSegundoPlano());
        else pi.send(c, 0, extra);
    }

    private static <T> T enMain(java.util.concurrent.Callable<T> f) throws Exception {
        if (Looper.myLooper() == Looper.getMainLooper()) return f.call();
        AtomicReference<T> r = new AtomicReference<>();
        AtomicReference<Exception> err = new AtomicReference<>();
        CountDownLatch l = new CountDownLatch(1);
        MAIN.post(() -> { try { r.set(f.call()); } catch (Exception e) { err.set(e); } l.countDown(); });
        if (!l.await(10, TimeUnit.SECONDS)) throw new Exception("tiempo agotado");
        if (err.get() != null) throw err.get();
        return r.get();
    }

    private static void requiere(Context c, String que, boolean tiene) throws Exception {
        if (!tiene) throw new Exception("Falta el permiso de " + que + ": Pau tiene que darlo en Jarvis → Ajustes → «Este móvil para tus IAs».");
    }

    // ===================================================================== estado

    private static DisplayMetrics metrics(Context c) {
        DisplayMetrics dm = new DisplayMetrics();
        DisplayManager d = (DisplayManager) c.getSystemService(Context.DISPLAY_SERVICE);
        d.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(dm);
        return dm;
    }

    /** Capturas y coordenadas van a escala: lado largo ≤ 1600 px. Lo que da la IA se multiplica por esto. */
    private static float escala(Context c) {
        DisplayMetrics dm = metrics(c);
        return Math.max(1f, Math.max(dm.widthPixels, dm.heightPixels) / 1600f);
    }

    private static JSONObject bateria(Context c) throws Exception {
        Intent b = c.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        BatteryManager bm = (BatteryManager) c.getSystemService(Context.BATTERY_SERVICE);
        JSONObject o = new JSONObject();
        int nivel = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
        if ((nivel <= 0 || nivel > 100) && b != null) nivel = Math.round(100f * b.getIntExtra(BatteryManager.EXTRA_LEVEL, 0) / Math.max(1, b.getIntExtra(BatteryManager.EXTRA_SCALE, 100)));
        o.put("nivel", nivel);
        if (b != null) {
            int st = b.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            o.put("cargando", st == BatteryManager.BATTERY_STATUS_CHARGING || st == BatteryManager.BATTERY_STATUS_FULL);
            o.put("llena", st == BatteryManager.BATTERY_STATUS_FULL);
            int pl = b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
            o.put("enchufe", pl == BatteryManager.BATTERY_PLUGGED_AC ? "cargador" : pl == BatteryManager.BATTERY_PLUGGED_USB ? "usb" : pl == BatteryManager.BATTERY_PLUGGED_WIRELESS ? "inalambrica" : "ninguno");
            o.put("temperatura_c", b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) / 10.0);
            o.put("voltaje_mv", b.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0));
            int h = b.getIntExtra(BatteryManager.EXTRA_HEALTH, 0);
            String[] salud = {"?", "desconocida", "buena", "sobrecalentada", "agotada", "sobretension", "fallo", "fria"};
            o.put("salud", h >= 0 && h < salud.length ? salud[h] : "?");
            String tec = b.getStringExtra(BatteryManager.EXTRA_TECHNOLOGY);
            if (tec != null) o.put("tecnologia", tec);
            if (Build.VERSION.SDK_INT >= 34) { int ciclos = b.getIntExtra(BatteryManager.EXTRA_CYCLE_COUNT, -1); if (ciclos >= 0) o.put("ciclos", ciclos); }
        }
        // salud en %: capacidad real ahora (contador de carga / nivel) frente a la de fábrica (PowerProfile, API oculta).
        // Android no da la cifra oficial a apps normales (STATE_OF_HEALTH exige permiso de sistema): es una ESTIMACIÓN,
        // más fiable con el nivel alto y el móvil en reposo.
        try {
            int cc = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER); // µAh restantes
            Class<?> pp = Class.forName("com.android.internal.os.PowerProfile");
            Object prof = pp.getConstructor(Context.class).newInstance(c);
            double diseno = (Double) pp.getMethod("getBatteryCapacity").invoke(prof);
            if (diseno > 0) o.put("capacidad_fabrica_mah", Math.round(diseno));
            if (cc > 0 && cc != Integer.MIN_VALUE && nivel >= 15) {
                long real = Math.round(cc / 1000.0 / (nivel / 100.0));
                o.put("capacidad_real_mah", real);
                if (diseno > 0) o.put("salud_estimada_pct", Math.min(100, Math.round(100.0 * real / diseno)));
            }
        } catch (Throwable ignored) { /* el fabricante no lo expone */ }
        int ua = bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW);
        if (ua != Integer.MIN_VALUE && ua != 0) o.put("corriente_ma", ua / 1000);
        if (Build.VERSION.SDK_INT >= 28) { long t = bm.computeChargeTimeRemaining(); if (t > 0) o.put("minutos_hasta_llena", t / 60000); }
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        o.put("ahorro_energia", pm.isPowerSaveMode());
        return o;
    }

    private static JSONObject info(Context c) throws Exception {
        JSONObject o = new JSONObject();
        o.put("movil", Build.MANUFACTURER + " " + Build.MODEL);
        o.put("android", Build.VERSION.RELEASE + " (SDK " + Build.VERSION.SDK_INT + ")");
        o.put("hora", hora(System.currentTimeMillis()));
        o.put("bateria", bateria(c));
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        KeyguardManager km = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
        o.put("pantalla_encendida", pm.isInteractive());
        o.put("bloqueado", km.isKeyguardLocked());
        o.put("app_en_pantalla", appActual());
        DisplayMetrics dm = metrics(c);
        o.put("pantalla_px", dm.widthPixels + "x" + dm.heightPixels);
        ConnectivityManager cm = (ConnectivityManager) c.getSystemService(Context.CONNECTIVITY_SERVICE);
        NetworkCapabilities nc = cm.getNetworkCapabilities(cm.getActiveNetwork());
        o.put("red", nc == null ? "sin red" : nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "wifi" : nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "datos moviles" : "otra");
        StatFs fs = new StatFs(Environment.getExternalStorageDirectory().getPath());
        o.put("almacenamiento", String.format(Locale.ROOT, "%.1f GB libres de %.1f GB", fs.getAvailableBytes() / 1e9, fs.getTotalBytes() / 1e9));
        AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        o.put("modo_sonido", new String[]{"silencio", "vibracion", "normal"}[Math.max(0, Math.min(2, am.getRingerMode()))]);
        o.put("musica_sonando", am.isMusicActive());
        o.put("permisos", Permisos.estado(c));
        return o;
    }

    private static String appActual() {
        Accesibilidad s = Accesibilidad.yo;
        if (s != null) {
            try { AccessibilityNodeInfo r = s.getRootInActiveWindow(); if (r != null && r.getPackageName() != null) return r.getPackageName().toString(); } catch (Exception ignored) {}
        }
        return Accesibilidad.appActual;
    }

    // ===================================================================== pantalla (accesibilidad)

    private static Accesibilidad acc() throws Exception {
        Accesibilidad s = Accesibilidad.yo;
        if (s == null) throw new Exception("El «Control del móvil» (accesibilidad) está desactivado: Pau tiene que activarlo en Jarvis → Ajustes → «Este móvil para tus IAs».");
        return s;
    }

    private static List<AccessibilityNodeInfo> raices(Accesibilidad s) {
        List<AccessibilityNodeInfo> r = new ArrayList<>();
        try {
            List<AccessibilityWindowInfo> ws = s.getWindows();
            for (AccessibilityWindowInfo w : ws) { AccessibilityNodeInfo n = w.getRoot(); if (n != null) r.add(n); }
        } catch (Exception ignored) {}
        if (r.isEmpty()) { AccessibilityNodeInfo n = s.getRootInActiveWindow(); if (n != null) r.add(n); }
        return r;
    }

    private static JSONObject pantalla(Context c, boolean todo) throws Exception {
        Accesibilidad s = acc();
        float e = escala(c);
        StringBuilder sb = new StringBuilder();
        DisplayMetrics dm = metrics(c);
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        sb.append("App: ").append(appActual()).append("   pantalla ").append(Math.round(dm.widthPixels / e)).append("x").append(Math.round(dm.heightPixels / e));
        if (!pm.isInteractive()) sb.append("   (PANTALLA APAGADA: usa `movil despertar`)");
        if (((KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE)).isKeyguardLocked()) sb.append("   (BLOQUEADO)");
        sb.append("\nFormato: #n Tipo «texto» (descripción) [id] @x,y centro {acciones}\n");
        synchronized (ultimos) {
            ultimos.clear();
            for (AccessibilityNodeInfo r : raices(s)) volcar(r, sb, e, todo, 0);
        }
        if (ultimos.isEmpty()) sb.append("(no se ve ningún elemento: puede ser un juego, un vídeo o una pantalla protegida; usa `movil captura`)\n");
        return ok(sb.toString());
    }

    private static void volcar(AccessibilityNodeInfo n, StringBuilder sb, float e, boolean todo, int prof) {
        if (n == null || prof > 60 || ultimos.size() >= 600) return;
        if (!n.isVisibleToUser()) return;
        String texto = n.getText() != null ? n.getText().toString() : "";
        String desc = n.getContentDescription() != null ? n.getContentDescription().toString() : "";
        String hint = Build.VERSION.SDK_INT >= 26 && n.getHintText() != null ? n.getHintText().toString() : "";
        boolean util = n.isClickable() || n.isLongClickable() || n.isEditable() || n.isScrollable() || n.isCheckable() || !texto.isEmpty() || !desc.isEmpty();
        if (util || todo) {
            Rect b = new Rect(); n.getBoundsInScreen(b);
            String cls = n.getClassName() != null ? n.getClassName().toString() : "";
            cls = cls.substring(cls.lastIndexOf('.') + 1);
            String id = n.getViewIdResourceName() != null ? n.getViewIdResourceName() : "";
            id = id.substring(id.indexOf('/') + 1);
            ultimos.add(n);
            sb.append('#').append(ultimos.size() - 1).append(' ').append(cls);
            if (!texto.isEmpty()) sb.append(" «").append(corta(texto, 200)).append('»');
            if (!desc.isEmpty() && !desc.equals(texto)) sb.append(" (").append(corta(desc, 120)).append(')');
            if (!hint.isEmpty() && !hint.equals(texto)) sb.append(" pista:«").append(corta(hint, 60)).append('»');
            if (!id.isEmpty()) sb.append(" [").append(id).append(']');
            sb.append(" @").append(Math.round(b.centerX() / e)).append(',').append(Math.round(b.centerY() / e));
            List<String> ac = new ArrayList<>();
            if (n.isClickable()) ac.add("toca");
            if (n.isLongClickable()) ac.add("mantener");
            if (n.isEditable()) ac.add("escribir");
            if (n.isScrollable()) ac.add("desplazable");
            if (n.isCheckable()) ac.add(n.isChecked() ? "marcado" : "sin marcar");
            if (n.isFocused()) ac.add("foco");
            if (!n.isEnabled()) ac.add("desactivado");
            if (!ac.isEmpty()) sb.append(" {").append(String.join(", ", ac)).append('}');
            sb.append('\n');
        }
        for (int i = 0; i < n.getChildCount(); i++) volcar(n.getChild(i), sb, e, todo, prof + 1);
    }

    private static String corta(String s, int n) { s = s.replace('\n', ' '); return s.length() > n ? s.substring(0, n) + "…" : s; }

    private static JSONObject captura(Context c) throws Exception {
        Accesibilidad s = acc();
        if (Build.VERSION.SDK_INT < 30) throw new Exception("Este Android es demasiado antiguo para hacer capturas desde la app (hace falta Android 11). Usa `movil pantalla`.");
        Bitmap bmp = null;
        String fallo = "";
        for (int intento = 0; intento < 3 && bmp == null; intento++) {
            if (intento > 0) SystemClock.sleep(700);   // Android limita las capturas a ~1 cada 0,3 s
            AtomicReference<Bitmap> r = new AtomicReference<>();
            AtomicReference<String> err = new AtomicReference<>("");
            CountDownLatch l = new CountDownLatch(1);
            s.takeScreenshot(Display.DEFAULT_DISPLAY, c.getMainExecutor(), new AccessibilityService.TakeScreenshotCallback() {
                @Override public void onSuccess(AccessibilityService.ScreenshotResult res) {
                    try {
                        Bitmap hw = Bitmap.wrapHardwareBuffer(res.getHardwareBuffer(), res.getColorSpace());
                        if (hw != null) r.set(hw.copy(Bitmap.Config.ARGB_8888, false));
                        res.getHardwareBuffer().close();
                    } catch (Exception ex) { err.set(ex.getMessage()); }
                    l.countDown();
                }
                @Override public void onFailure(int code) {
                    err.set(code == 3 ? "pantalla protegida (app de banco, contraseña…): Android no deja capturarla" : "código " + code);
                    l.countDown();
                }
            });
            l.await(8, TimeUnit.SECONDS);
            bmp = r.get();
            fallo = err.get();
            if (fallo.startsWith("pantalla protegida")) break;
        }
        if (bmp == null) throw new Exception("No se pudo hacer la captura: " + fallo);
        float e = escala(c);
        int w = Math.round(bmp.getWidth() / e), h = Math.round(bmp.getHeight() / e);
        if (e > 1f) { Bitmap sc = Bitmap.createScaledBitmap(bmp, w, h, true); bmp.recycle(); bmp = sc; }
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        bmp.compress(Bitmap.CompressFormat.JPEG, 80, bo);
        bmp.recycle();
        JSONObject o = new JSONObject();
        o.put("tipo", "captura").put("ancho", w).put("alto", h).put("app", appActual());
        o.put("b64", Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP));
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        if (!pm.isInteractive()) o.put("aviso", "la pantalla está apagada (la captura sale negra): usa `movil despertar`");
        return o;
    }

    private static boolean gesto(Accesibilidad s, Path p, long ms) throws Exception {
        GestureDescription g = new GestureDescription.Builder().addStroke(new GestureDescription.StrokeDescription(p, 0, Math.max(1, ms))).build();
        CountDownLatch l = new CountDownLatch(1);
        AtomicReference<Boolean> ok = new AtomicReference<>(false);
        boolean enviado = enMain(() -> s.dispatchGesture(g, new AccessibilityService.GestureResultCallback() {
            @Override public void onCompleted(GestureDescription gd) { ok.set(true); l.countDown(); }
            @Override public void onCancelled(GestureDescription gd) { l.countDown(); }
        }, null));
        if (!enviado) throw new Exception("Android rechazó el gesto");
        l.await(ms + 5000, TimeUnit.MILLISECONDS);
        return ok.get();
    }

    private static AccessibilityNodeInfo buscarTexto(Accesibilidad s, String texto) {
        String t = norm(texto);
        AccessibilityNodeInfo mejor = null;
        for (AccessibilityNodeInfo r : raices(s)) {
            List<AccessibilityNodeInfo> l = r.findAccessibilityNodeInfosByText(texto);
            for (AccessibilityNodeInfo n : l) {
                if (!n.isVisibleToUser()) continue;
                String nt = norm(n.getText() != null ? n.getText().toString() : n.getContentDescription() != null ? n.getContentDescription().toString() : "");
                if (nt.equals(t)) return n;   // coincidencia exacta: esa
                if (mejor == null) mejor = n;
            }
        }
        if (mejor != null) return mejor;
        // también por descripción (iconos sin texto: «Enviar», «Atrás»…)
        for (AccessibilityNodeInfo r : raices(s)) { AccessibilityNodeInfo n = buscarDesc(r, t, 0); if (n != null) return n; }
        return null;
    }

    private static AccessibilityNodeInfo buscarDesc(AccessibilityNodeInfo n, String t, int prof) {
        if (n == null || prof > 60) return null;
        if (n.isVisibleToUser() && n.getContentDescription() != null && norm(n.getContentDescription().toString()).contains(t)) return n;
        for (int i = 0; i < n.getChildCount(); i++) { AccessibilityNodeInfo r = buscarDesc(n.getChild(i), t, prof + 1); if (r != null) return r; }
        return null;
    }

    private static String describe(AccessibilityNodeInfo n) {
        String t = n.getText() != null ? n.getText().toString() : n.getContentDescription() != null ? n.getContentDescription().toString() : "";
        String cls = n.getClassName() != null ? n.getClassName().toString() : "";
        return cls.substring(cls.lastIndexOf('.') + 1) + (t.isEmpty() ? "" : " «" + corta(t, 80) + "»");
    }

    private static JSONObject tocar(Context c, JSONObject a, boolean largo) throws Exception {
        Accesibilidad s = acc();
        float e = escala(c);
        AccessibilityNodeInfo n = null;
        if (a.has("indice")) {
            synchronized (ultimos) {
                int i = a.getInt("indice");
                if (i < 0 || i >= ultimos.size()) throw new Exception("No hay elemento #" + i + ": vuelve a mirar con `movil pantalla`");
                n = ultimos.get(i);
            }
            n.refresh();
        } else if (a.has("texto")) {
            n = buscarTexto(s, a.getString("texto"));
            if (n == null) throw new Exception("No veo nada con el texto «" + a.getString("texto") + "» en pantalla. Mira `movil pantalla` o `movil captura`.");
        }
        String que;
        if (n != null) {
            // primero la acción del propio elemento (o del padre que la tenga): más fiable que tocar coordenadas
            int accion = largo ? AccessibilityNodeInfo.ACTION_LONG_CLICK : AccessibilityNodeInfo.ACTION_CLICK;
            AccessibilityNodeInfo p = n;
            for (int i = 0; p != null && i < 6; i++, p = p.getParent()) {
                if ((largo ? p.isLongClickable() : p.isClickable()) && p.performAction(accion)) {
                    SystemClock.sleep(500);
                    return ok("Tocado " + describe(n) + (largo ? " (pulsación larga)" : "") + ". App ahora: " + appActual());
                }
            }
            Rect b = new Rect(); n.getBoundsInScreen(b);
            Path path = new Path(); path.moveTo(b.centerX(), b.centerY());
            gesto(s, path, largo ? 900 : 60);
            que = describe(n);
        } else {
            if (!a.has("x") || !a.has("y")) throw new Exception("Falta qué tocar: x y, #n o texto");
            float x = (float) a.getDouble("x") * e, y = (float) a.getDouble("y") * e;
            Path path = new Path(); path.moveTo(x, y);
            gesto(s, path, largo ? 900 : 60);
            que = "(" + a.getDouble("x") + ", " + a.getDouble("y") + ")";
        }
        SystemClock.sleep(500);
        return ok("Tocado " + que + (largo ? " (pulsación larga)" : "") + ". App ahora: " + appActual());
    }

    private static JSONObject deslizar(Context c, JSONObject a) throws Exception {
        Accesibilidad s = acc();
        float e = escala(c);
        Path p = new Path();
        p.moveTo((float) a.getDouble("x1") * e, (float) a.getDouble("y1") * e);
        p.lineTo((float) a.getDouble("x2") * e, (float) a.getDouble("y2") * e);
        gesto(s, p, Math.max(50, a.optInt("ms", 350)));
        SystemClock.sleep(400);
        return ok("Deslizado");
    }

    private static JSONObject desplazar(Context c, String dir) throws Exception {
        Accesibilidad s = acc();
        DisplayMetrics dm = metrics(c);
        float w = dm.widthPixels, h = dm.heightPixels;
        Path p = new Path();
        switch (norm(dir)) {
            case "arriba": p.moveTo(w / 2, h * 0.3f); p.lineTo(w / 2, h * 0.75f); break;
            case "izquierda": p.moveTo(w * 0.2f, h / 2); p.lineTo(w * 0.85f, h / 2); break;
            case "derecha": p.moveTo(w * 0.85f, h / 2); p.lineTo(w * 0.2f, h / 2); break;
            default: p.moveTo(w / 2, h * 0.75f); p.lineTo(w / 2, h * 0.3f);
        }
        gesto(s, p, 400);
        SystemClock.sleep(500);
        return ok("Desplazado hacia " + dir);
    }

    private static AccessibilityNodeInfo campoActivo(Accesibilidad s) {
        for (AccessibilityNodeInfo r : raices(s)) { AccessibilityNodeInfo f = r.findFocus(AccessibilityNodeInfo.FOCUS_INPUT); if (f != null && f.isEditable()) return f; }
        for (AccessibilityNodeInfo r : raices(s)) { AccessibilityNodeInfo f = primerEditable(r, 0); if (f != null) return f; }
        return null;
    }

    private static AccessibilityNodeInfo primerEditable(AccessibilityNodeInfo n, int prof) {
        if (n == null || prof > 60) return null;
        if (n.isEditable() && n.isVisibleToUser()) return n;
        for (int i = 0; i < n.getChildCount(); i++) { AccessibilityNodeInfo r = primerEditable(n.getChild(i), prof + 1); if (r != null) return r; }
        return null;
    }

    private static JSONObject escribir(String texto, boolean enviar, boolean anadir) throws Exception {
        Accesibilidad s = acc();
        AccessibilityNodeInfo f = campoActivo(s);
        if (f == null) throw new Exception("No hay ningún campo de texto en pantalla. Toca primero el campo (movil tocar …).");
        f.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
        String previo = "";
        if (anadir && f.getText() != null && !(Build.VERSION.SDK_INT >= 26 && f.isShowingHintText())) previo = f.getText().toString();
        Bundle b = new Bundle();
        b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, previo + texto);
        if (!f.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b)) throw new Exception("El campo no aceptó el texto");
        String extra = "";
        if (enviar) {
            SystemClock.sleep(300);
            boolean hecho = false;
            if (Build.VERSION.SDK_INT >= 30) { f.refresh(); hecho = f.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId()); }
            if (!hecho) {
                for (String t : new String[]{"Enviar", "Send", "Buscar", "Search"}) {
                    AccessibilityNodeInfo bt = buscarTexto(s, t);
                    if (bt != null) { for (AccessibilityNodeInfo p = bt; p != null; p = p.getParent()) if (p.isClickable() && p.performAction(AccessibilityNodeInfo.ACTION_CLICK)) { hecho = true; break; } }
                    if (hecho) break;
                }
            }
            extra = hecho ? " y enviado" : " (no encontré cómo enviarlo: toca el botón de enviar)";
        }
        SystemClock.sleep(300);
        return ok("Escrito" + extra);
    }

    private static JSONObject tecla(Context c, String t) throws Exception {
        Accesibilidad s = acc();
        int g;
        switch (norm(t)) {
            case "atras": case "back": g = AccessibilityService.GLOBAL_ACTION_BACK; break;
            case "inicio": case "home": g = AccessibilityService.GLOBAL_ACTION_HOME; break;
            case "recientes": g = AccessibilityService.GLOBAL_ACTION_RECENTS; break;
            case "notificaciones": g = AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS; break;
            case "ajustes_rapidos": g = AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS; break;
            case "bloquear": g = AccessibilityService.GLOBAL_ACTION_LOCK_SCREEN; break;
            case "captura": g = AccessibilityService.GLOBAL_ACTION_TAKE_SCREENSHOT; break;
            case "intro": case "enter": {
                AccessibilityNodeInfo f = campoActivo(s);
                if (f != null && Build.VERSION.SDK_INT >= 30 && f.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) return ok("Intro");
                throw new Exception("No hay campo donde pulsar intro");
            }
            default: throw new Exception("Tecla desconocida: " + t);
        }
        if (!enMain(() -> s.performGlobalAction(g))) throw new Exception("Android no aceptó la tecla " + t);
        SystemClock.sleep(500);
        return ok("Pulsado " + t + ". App ahora: " + appActual());
    }

    @SuppressWarnings("deprecation")
    private static JSONObject despertar(Context c) throws Exception {
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wl = pm.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP | PowerManager.ON_AFTER_RELEASE, "jarvis:despertar");
        wl.acquire(4000);
        SystemClock.sleep(800);
        boolean bloq = ((KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE)).isKeyguardLocked();
        return ok("Pantalla encendida" + (bloq ? " (está bloqueada: el desbloqueo con PIN/huella lo tiene que hacer Pau)" : ""));
    }

    // ===================================================================== apps

    private static List<ResolveInfo> lanzables(Context c) {
        Intent i = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        return c.getPackageManager().queryIntentActivities(i, 0);
    }

    private static JSONObject apps(Context c, String filtro) throws Exception {
        PackageManager pm = c.getPackageManager();
        String f = norm(filtro);
        List<String> l = new ArrayList<>();
        for (ResolveInfo r : lanzables(c)) {
            String lab = r.loadLabel(pm).toString(), pkg = r.activityInfo.packageName;
            if (f.isEmpty() || norm(lab).contains(f) || pkg.contains(f)) l.add(lab + "  (" + pkg + ")");
        }
        Collections.sort(l, String.CASE_INSENSITIVE_ORDER);
        return ok(l.isEmpty() ? "Ninguna app coincide" : String.join("\n", l));
    }

    private static JSONObject abrir(Context c, String app) throws Exception {
        PackageManager pm = c.getPackageManager();
        String pkg = null, lab = app;
        if (app.contains(".") && pm.getLaunchIntentForPackage(app) != null) pkg = app;
        if (pkg == null) {
            String f = norm(app);
            for (ResolveInfo r : lanzables(c)) {
                String l = norm(r.loadLabel(pm).toString());
                if (l.equals(f)) { pkg = r.activityInfo.packageName; lab = r.loadLabel(pm).toString(); break; }
                if (pkg == null && (l.contains(f) || r.activityInfo.packageName.contains(f))) { pkg = r.activityInfo.packageName; lab = r.loadLabel(pm).toString(); }
            }
        }
        if (pkg == null) throw new Exception("No encuentro la app «" + app + "» (mira `movil apps`)");
        Intent i = pm.getLaunchIntentForPackage(pkg);
        if (i == null) throw new Exception("La app " + pkg + " no se puede abrir");
        i.addFlags(Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        lanzar(c, i);
        SystemClock.sleep(1200);
        return ok("Abierta " + lab + " (" + pkg + "). En pantalla: " + appActual());
    }

    private static JSONObject url(Context c, String u) throws Exception {
        if (u.isEmpty()) throw new Exception("Falta la URL");
        lanzar(c, new Intent(Intent.ACTION_VIEW, Uri.parse(u)));
        SystemClock.sleep(1000);
        return ok("Abierto " + u + " en " + appActual());
    }

    private static JSONObject ajustes(Context c, String cual) throws Exception {
        Map<String, String> m = new HashMap<>();
        m.put("", Settings.ACTION_SETTINGS); m.put("wifi", Settings.ACTION_WIFI_SETTINGS); m.put("bluetooth", Settings.ACTION_BLUETOOTH_SETTINGS);
        m.put("bateria", Intent.ACTION_POWER_USAGE_SUMMARY); m.put("pantalla", Settings.ACTION_DISPLAY_SETTINGS); m.put("sonido", Settings.ACTION_SOUND_SETTINGS);
        m.put("datos", Settings.ACTION_DATA_USAGE_SETTINGS); m.put("ubicacion", Settings.ACTION_LOCATION_SOURCE_SETTINGS); m.put("apps", Settings.ACTION_APPLICATION_SETTINGS);
        m.put("almacenamiento", Settings.ACTION_INTERNAL_STORAGE_SETTINGS); m.put("accesibilidad", Settings.ACTION_ACCESSIBILITY_SETTINGS);
        String a = m.get(norm(cual));
        if (a == null) throw new Exception("Pantalla de ajustes desconocida. Opciones: " + String.join(", ", m.keySet()));
        lanzar(c, new Intent(a));
        SystemClock.sleep(1000);
        return ok("Abiertos los ajustes de " + (cual.isEmpty() ? "Android" : cual));
    }

    // ===================================================================== notificaciones

    private static Notificaciones notiSvc() throws Exception {
        Notificaciones n = Notificaciones.yo;
        if (n == null) throw new Exception("La lectura de notificaciones está desactivada: Pau tiene que activarla en Jarvis → Ajustes → «Este móvil para tus IAs».");
        return n;
    }

    private static JSONObject notis(Context c, boolean historial, int n) throws Exception {
        Notificaciones s = notiSvc();
        JSONArray l = new JSONArray();
        if (historial) {
            synchronized (Notificaciones.historial) {
                List<JSONObject> h = new ArrayList<>(Notificaciones.historial);
                for (int i = h.size() - 1; i >= 0 && l.length() < n; i--) l.put(h.get(i));
            }
        } else {
            StatusBarNotification[] act = s.getActiveNotifications();
            if (act != null) {
                Arrays.sort(act, (x, y) -> Long.compare(y.getPostTime(), x.getPostTime()));
                for (StatusBarNotification sbn : act) {
                    if (c.getPackageName().equals(sbn.getPackageName())) continue;
                    JSONObject d = Notificaciones.describir(c, sbn);
                    if (d.optString("titulo").isEmpty() && d.optString("texto").isEmpty()) continue;
                    l.put(d);
                    if (l.length() >= n) break;
                }
            }
        }
        return new JSONObject().put("notificaciones", l).put("total", l.length());
    }

    private static StatusBarNotification buscarNoti(String clave) throws Exception {
        Notificaciones s = notiSvc();
        StatusBarNotification[] act = s.getActiveNotifications();
        if (act != null) {
            for (StatusBarNotification x : act) if (x.getKey().equals(clave)) return x;
            for (StatusBarNotification x : act) if (x.getKey().contains(clave)) return x;
        }
        throw new Exception("Esa notificación ya no está (mira `movil notis`)");
    }

    private static JSONObject notiResponder(Context c, String clave, String texto) throws Exception {
        StatusBarNotification sbn = buscarNoti(clave);
        Notification.Action elegida = null;
        List<Notification.Action> acciones = new ArrayList<>();
        if (sbn.getNotification().actions != null) acciones.addAll(Arrays.asList(sbn.getNotification().actions));
        acciones.addAll(new Notification.WearableExtender(sbn.getNotification()).getActions());
        for (Notification.Action a : acciones) if (a.getRemoteInputs() != null && a.getRemoteInputs().length > 0) { elegida = a; break; }
        if (elegida == null) throw new Exception("Esta notificación no permite responder desde fuera: abre la app (movil noti_abrir) y escribe en pantalla");
        Intent in = new Intent();
        Bundle b = new Bundle();
        for (RemoteInput ri : elegida.getRemoteInputs()) b.putCharSequence(ri.getResultKey(), texto);
        RemoteInput.addResultsToIntent(elegida.getRemoteInputs(), in, b);
        enviarPI(c, elegida.actionIntent, in);
        return ok("Respondido en " + Notificaciones.etiqueta(c, sbn.getPackageName()) + " a «" + Notificaciones.str(sbn.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE)) + "»");
    }

    private static JSONObject notiAbrir(Context c, String clave) throws Exception {
        StatusBarNotification sbn = buscarNoti(clave);
        PendingIntent pi = sbn.getNotification().contentIntent;
        if (pi == null) throw new Exception("Esta notificación no abre nada");
        enviarPI(c, pi, null);
        SystemClock.sleep(1200);
        return ok("Abierta. En pantalla: " + appActual());
    }

    private static JSONObject notiQuitar(String clave) throws Exception {
        StatusBarNotification sbn = buscarNoti(clave);
        notiSvc().cancelNotification(sbn.getKey());
        return ok("Quitada");
    }

    private static JSONObject notiAccion(Context c, String clave, String accion) throws Exception {
        StatusBarNotification sbn = buscarNoti(clave);
        Notification.Action[] as = sbn.getNotification().actions;
        if (as != null) for (Notification.Action a : as) {
            if (norm(Notificaciones.str(a.title)).contains(norm(accion))) { enviarPI(c, a.actionIntent, null); return ok("Hecho: " + a.title); }
        }
        throw new Exception("La notificación no tiene la acción «" + accion + "»");
    }

    // ===================================================================== SMS, llamadas, contactos

    private static final Map<String, String> nombres = new HashMap<>();

    private static String nombreDe(Context c, String numero) {
        if (numero == null || numero.isEmpty() || !Permisos.tiene(c, Permisos.CONTACTOS)) return "";
        synchronized (nombres) {
            if (nombres.containsKey(numero)) return nombres.get(numero);
            String n = "";
            try (Cursor cu = c.getContentResolver().query(Uri.withAppendedPath(ContactsContract.PhoneLookup.CONTENT_FILTER_URI, Uri.encode(numero)),
                new String[]{ContactsContract.PhoneLookup.DISPLAY_NAME}, null, null, null)) {
                if (cu != null && cu.moveToFirst()) n = cu.getString(0);
            } catch (Exception ignored) {}
            nombres.put(numero, n);
            return n;
        }
    }

    private static JSONObject sms(Context c, String filtro, int n) throws Exception {
        requiere(c, "SMS", Permisos.tiene(c, Permisos.SMS));
        String sel = null; String[] args = null;
        if (!filtro.isEmpty()) { sel = "address LIKE ? OR body LIKE ?"; args = new String[]{"%" + filtro + "%", "%" + filtro + "%"}; }
        JSONArray l = new JSONArray();
        try (Cursor cu = c.getContentResolver().query(Uri.parse("content://sms"), new String[]{"address", "body", "date", "type", "read"}, sel, args, "date DESC")) {
            while (cu != null && cu.moveToNext() && l.length() < n) {
                String num = cu.getString(0);
                JSONObject o = new JSONObject();
                o.put("numero", num);
                String nom = nombreDe(c, num); if (!nom.isEmpty()) o.put("contacto", nom);
                o.put("texto", cu.getString(1));
                o.put("hora", hora(cu.getLong(2)));
                o.put("tipo", cu.getInt(3) == 2 ? "enviado" : cu.getInt(3) == 1 ? "recibido" : "otro");
                if (cu.getInt(4) == 0) o.put("sin_leer", true);
                l.put(o);
            }
        }
        return new JSONObject().put("sms", l);
    }

    @SuppressWarnings("deprecation")
    private static JSONObject smsEnviar(Context c, String numero, String texto) throws Exception {
        requiere(c, "SMS", Permisos.tiene(c, Manifest.SEND));
        if (numero.isEmpty() || texto.isEmpty()) throw new Exception("Falta número o texto");
        SmsManager sm = Build.VERSION.SDK_INT >= 31 ? c.getSystemService(SmsManager.class) : SmsManager.getDefault();
        ArrayList<String> partes = sm.divideMessage(texto);
        sm.sendMultipartTextMessage(numero, null, partes, null, null);
        String nom = nombreDe(c, numero);
        return ok("SMS enviado a " + (nom.isEmpty() ? numero : nom + " (" + numero + ")"));
    }

    /** Nombres de permisos sueltos (para no repetir el import de android.Manifest con el de Permisos). */
    private static final class Manifest {
        static final String SEND = android.Manifest.permission.SEND_SMS;
        static final String CALL = android.Manifest.permission.CALL_PHONE;
        static final String LOG = android.Manifest.permission.READ_CALL_LOG;
    }

    private static JSONObject llamadas(Context c, int n) throws Exception {
        requiere(c, "registro de llamadas", Permisos.tiene(c, Manifest.LOG));
        JSONArray l = new JSONArray();
        try (Cursor cu = c.getContentResolver().query(CallLog.Calls.CONTENT_URI,
            new String[]{CallLog.Calls.NUMBER, CallLog.Calls.CACHED_NAME, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION},
            null, null, CallLog.Calls.DATE + " DESC")) {
            while (cu != null && cu.moveToNext() && l.length() < n) {
                int t = cu.getInt(2);
                JSONObject o = new JSONObject();
                o.put("numero", cu.getString(0));
                if (cu.getString(1) != null) o.put("contacto", cu.getString(1));
                o.put("tipo", t == CallLog.Calls.INCOMING_TYPE ? "entrante" : t == CallLog.Calls.OUTGOING_TYPE ? "saliente" : t == CallLog.Calls.MISSED_TYPE ? "perdida" : t == CallLog.Calls.REJECTED_TYPE ? "rechazada" : "otra");
                o.put("hora", hora(cu.getLong(3)));
                o.put("segundos", cu.getLong(4));
                l.put(o);
            }
        }
        return new JSONObject().put("llamadas", l);
    }

    private static JSONObject llamar(Context c, String numero) throws Exception {
        requiere(c, "llamadas", Permisos.tiene(c, Manifest.CALL));
        if (numero.isEmpty()) throw new Exception("Falta el número");
        lanzar(c, new Intent(Intent.ACTION_CALL, Uri.parse("tel:" + Uri.encode(numero))));
        return ok("Llamando a " + numero);
    }

    private static JSONObject colgar(Context c) throws Exception {
        if (Build.VERSION.SDK_INT < 28) throw new Exception("Colgar necesita Android 9");
        requiere(c, "llamadas", Permisos.tiene(c, Permisos.llamadas()));
        TelecomManager tm = (TelecomManager) c.getSystemService(Context.TELECOM_SERVICE);
        @SuppressWarnings("deprecation") boolean r = tm.endCall();
        return ok(r ? "Llamada colgada" : "No había ninguna llamada");
    }

    private static JSONObject contactos(Context c, String filtro) throws Exception {
        requiere(c, "contactos", Permisos.tiene(c, Permisos.CONTACTOS));
        ContentResolver cr = c.getContentResolver();
        Map<String, JSONObject> m = new java.util.LinkedHashMap<>();
        String sel = filtro.isEmpty() ? null : ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " LIKE ? OR " + ContactsContract.CommonDataKinds.Phone.NUMBER + " LIKE ?";
        String[] args = filtro.isEmpty() ? null : new String[]{"%" + filtro + "%", "%" + filtro + "%"};
        try (Cursor cu = cr.query(ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
            new String[]{ContactsContract.CommonDataKinds.Phone.CONTACT_ID, ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER},
            sel, args, ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME + " ASC")) {
            while (cu != null && cu.moveToNext() && m.size() < 100) {
                String id = cu.getString(0);
                JSONObject o = m.get(id);
                if (o == null) { o = new JSONObject().put("nombre", cu.getString(1)).put("telefonos", new JSONArray()); m.put(id, o); }
                o.getJSONArray("telefonos").put(cu.getString(2));
            }
        }
        if (!filtro.isEmpty()) {
            try (Cursor cu = cr.query(ContactsContract.CommonDataKinds.Email.CONTENT_URI,
                new String[]{ContactsContract.CommonDataKinds.Email.CONTACT_ID, ContactsContract.CommonDataKinds.Email.DISPLAY_NAME, ContactsContract.CommonDataKinds.Email.ADDRESS},
                ContactsContract.CommonDataKinds.Email.DISPLAY_NAME + " LIKE ? OR " + ContactsContract.CommonDataKinds.Email.ADDRESS + " LIKE ?",
                new String[]{"%" + filtro + "%", "%" + filtro + "%"}, null)) {
                while (cu != null && cu.moveToNext() && m.size() < 120) {
                    String id = cu.getString(0);
                    JSONObject o = m.get(id);
                    if (o == null) { o = new JSONObject().put("nombre", cu.getString(1)); m.put(id, o); }
                    if (!o.has("correos")) o.put("correos", new JSONArray());
                    o.getJSONArray("correos").put(cu.getString(2));
                }
            }
        }
        return new JSONObject().put("contactos", new JSONArray(m.values()));
    }

    // ===================================================================== calendario y alarmas

    private static long fecha(String s) throws Exception {
        for (String f : new String[]{"yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm", "yyyy-MM-dd"}) {
            try {
                SimpleDateFormat p = new SimpleDateFormat(f, Locale.ROOT);
                p.setLenient(false);
                p.setTimeZone(TimeZone.getTimeZone("Europe/Madrid"));
                Date d = p.parse(s.length() > 19 ? s.substring(0, 19) : s);
                if (d != null) return d.getTime();
            } catch (Exception ignored) {}
        }
        throw new Exception("Fecha no válida: «" + s + "» (usa 2026-11-13T10:00)");
    }

    private static JSONObject calendario(Context c, int dias) throws Exception {
        requiere(c, "calendario", Permisos.tiene(c, Permisos.CALENDARIO));
        long ini = System.currentTimeMillis() - 3600_000L, fin = ini + Math.max(1, dias) * 86400_000L;
        JSONArray l = new JSONArray();
        try (Cursor cu = CalendarContract.Instances.query(c.getContentResolver(),
            new String[]{CalendarContract.Instances.TITLE, CalendarContract.Instances.BEGIN, CalendarContract.Instances.END,
                CalendarContract.Instances.EVENT_LOCATION, CalendarContract.Instances.ALL_DAY, CalendarContract.Instances.CALENDAR_DISPLAY_NAME, CalendarContract.Instances.DESCRIPTION},
            ini, fin)) {
            List<JSONObject> tmp = new ArrayList<>();
            while (cu != null && cu.moveToNext()) {
                JSONObject o = new JSONObject();
                o.put("titulo", cu.getString(0));
                o.put("inicio", hora(cu.getLong(1))).put("_ms", cu.getLong(1));
                o.put("fin", hora(cu.getLong(2)));
                if (cu.getString(3) != null && !cu.getString(3).isEmpty()) o.put("lugar", cu.getString(3));
                if (cu.getInt(4) == 1) o.put("todo_el_dia", true);
                o.put("calendario", cu.getString(5));
                if (cu.getString(6) != null && !cu.getString(6).isEmpty()) o.put("descripcion", corta(cu.getString(6), 300));
                tmp.add(o);
            }
            Collections.sort(tmp, (x, y) -> Long.compare(x.optLong("_ms"), y.optLong("_ms")));
            for (JSONObject o : tmp) { o.remove("_ms"); l.put(o); }
        }
        return new JSONObject().put("eventos", l);
    }

    private static JSONObject evento(Context c, JSONObject a) throws Exception {
        requiere(c, "calendario", Permisos.tiene(c, Permisos.CALENDARIO));
        long calId = -1; String calNom = "";
        try (Cursor cu = c.getContentResolver().query(CalendarContract.Calendars.CONTENT_URI,
            new String[]{CalendarContract.Calendars._ID, CalendarContract.Calendars.CALENDAR_DISPLAY_NAME, CalendarContract.Calendars.IS_PRIMARY, CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL},
            CalendarContract.Calendars.VISIBLE + "=1 AND " + CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL + ">=" + CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR, null, null)) {
            while (cu != null && cu.moveToNext()) {
                if (calId < 0 || cu.getInt(2) == 1) { calId = cu.getLong(0); calNom = cu.getString(1); }
            }
        }
        if (calId < 0) throw new Exception("No hay ningún calendario donde escribir");
        ContentValues v = new ContentValues();
        v.put(CalendarContract.Events.CALENDAR_ID, calId);
        v.put(CalendarContract.Events.TITLE, a.optString("titulo"));
        v.put(CalendarContract.Events.DTSTART, fecha(a.optString("inicio")));
        v.put(CalendarContract.Events.DTEND, fecha(a.optString("fin")));
        if (!a.optString("lugar").isEmpty()) v.put(CalendarContract.Events.EVENT_LOCATION, a.optString("lugar"));
        v.put(CalendarContract.Events.EVENT_TIMEZONE, "Europe/Madrid");
        Uri u = c.getContentResolver().insert(CalendarContract.Events.CONTENT_URI, v);
        if (u == null) throw new Exception("El calendario no aceptó el evento");
        return ok("Evento «" + a.optString("titulo") + "» creado en " + calNom);
    }

    private static JSONObject alarma(Context c, JSONObject a) throws Exception {
        Intent i = new Intent(AlarmClock.ACTION_SET_ALARM)
            .putExtra(AlarmClock.EXTRA_HOUR, a.optInt("hora")).putExtra(AlarmClock.EXTRA_MINUTES, a.optInt("minuto"))
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true);
        if (!a.optString("nombre").isEmpty()) i.putExtra(AlarmClock.EXTRA_MESSAGE, a.optString("nombre"));
        lanzar(c, i);
        return ok(String.format(Locale.ROOT, "Alarma puesta a las %02d:%02d", a.optInt("hora"), a.optInt("minuto")));
    }

    private static JSONObject temporizador(Context c, JSONObject a) throws Exception {
        Intent i = new Intent(AlarmClock.ACTION_SET_TIMER).putExtra(AlarmClock.EXTRA_LENGTH, a.optInt("segundos", 60)).putExtra(AlarmClock.EXTRA_SKIP_UI, true);
        if (!a.optString("nombre").isEmpty()) i.putExtra(AlarmClock.EXTRA_MESSAGE, a.optString("nombre"));
        lanzar(c, i);
        return ok("Temporizador de " + a.optInt("segundos", 60) + " s en marcha");
    }

    // ===================================================================== ubicación

    private static JSONObject ubicacion(Context c) throws Exception {
        requiere(c, "ubicación", Permisos.tiene(c, Permisos.UBICACION));
        LocationManager lm = (LocationManager) c.getSystemService(Context.LOCATION_SERVICE);
        Location loc = null;
        if (Build.VERSION.SDK_INT >= 30) {
            List<String> provs = new ArrayList<>();
            if (Build.VERSION.SDK_INT >= 31 && lm.getAllProviders().contains(LocationManager.FUSED_PROVIDER)) provs.add(LocationManager.FUSED_PROVIDER);
            provs.add(LocationManager.GPS_PROVIDER);
            provs.add(LocationManager.NETWORK_PROVIDER);
            for (String p : provs) {
                if (!lm.isProviderEnabled(p) && !p.equals(LocationManager.FUSED_PROVIDER)) continue;
                AtomicReference<Location> r = new AtomicReference<>();
                CountDownLatch l = new CountDownLatch(1);
                try {
                    lm.getCurrentLocation(p, null, c.getMainExecutor(), x -> { r.set(x); l.countDown(); });
                    l.await(p.equals(LocationManager.GPS_PROVIDER) ? 25 : 12, TimeUnit.SECONDS);
                } catch (Exception ignored) {}
                if (r.get() != null) { loc = r.get(); break; }
            }
        }
        if (loc == null) {
            for (String p : lm.getProviders(true)) {
                Location x = lm.getLastKnownLocation(p);
                if (x != null && (loc == null || x.getTime() > loc.getTime())) loc = x;
            }
        }
        if (loc == null) throw new Exception("No hay ubicación (¿ubicación del móvil apagada?" + (Permisos.estado(c).optBoolean("ubicacion_siempre") ? "" : " Falta también el permiso «Permitir siempre»") + ")");
        JSONObject o = new JSONObject();
        o.put("lat", loc.getLatitude()).put("lon", loc.getLongitude());
        o.put("precision_m", Math.round(loc.getAccuracy()));
        o.put("hora", hora(loc.getTime()));
        o.put("antiguedad_s", (System.currentTimeMillis() - loc.getTime()) / 1000);
        if (loc.hasSpeed()) o.put("velocidad_kmh", Math.round(loc.getSpeed() * 3.6));
        o.put("mapa", String.format(Locale.ROOT, "https://maps.google.com/?q=%.6f,%.6f", loc.getLatitude(), loc.getLongitude()));
        return o;
    }

    // ===================================================================== archivos

    private static JSONObject archivos(String ruta) throws Exception {
        File d = ruta.isEmpty() ? Environment.getExternalStorageDirectory() : new File(ruta.startsWith("/") ? ruta : Environment.getExternalStorageDirectory() + "/" + ruta);
        if (!d.exists()) throw new Exception("No existe " + d);
        if (d.isFile()) return new JSONObject().put("archivo", d.getPath()).put("bytes", d.length()).put("fecha", hora(d.lastModified()));
        File[] fs = d.listFiles();
        if (fs == null) throw new Exception("No se puede leer " + d + " (¿falta el permiso de «Todos los archivos»?)");
        Arrays.sort(fs, (x, y) -> x.isDirectory() != y.isDirectory() ? (x.isDirectory() ? -1 : 1) : Long.compare(y.lastModified(), x.lastModified()));
        StringBuilder sb = new StringBuilder(d.getPath()).append('\n');
        int n = 0;
        for (File f : fs) {
            if (n++ >= 400) { sb.append("… y ").append(fs.length - 400).append(" más\n"); break; }
            sb.append(f.isDirectory() ? "[carpeta] " : "").append(f.getName());
            if (f.isFile()) sb.append("  ").append(tam(f.length()));
            sb.append("  ").append(hora(f.lastModified())).append('\n');
        }
        return ok(sb.toString());
    }

    private static String tam(long b) {
        if (b < 1024) return b + " B";
        if (b < 1 << 20) return String.format(Locale.ROOT, "%.1f KB", b / 1024.0);
        if (b < 1 << 30) return String.format(Locale.ROOT, "%.1f MB", b / 1048576.0);
        return String.format(Locale.ROOT, "%.2f GB", b / 1073741824.0);
    }

    @SuppressWarnings("deprecation")
    private static JSONObject fotos(Context c, int n) throws Exception {
        requiere(c, "fotos", Permisos.tiene(c, Permisos.fotos()) || Permisos.archivos(c));
        JSONArray l = new JSONArray();
        try (Cursor cu = c.getContentResolver().query(MediaStore.Files.getContentUri("external"),
            new String[]{MediaStore.MediaColumns.DATA, MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED, MediaStore.MediaColumns.SIZE, MediaStore.Files.FileColumns.MEDIA_TYPE},
            MediaStore.Files.FileColumns.MEDIA_TYPE + " IN (1,3)", null, MediaStore.MediaColumns.DATE_ADDED + " DESC")) {
            while (cu != null && cu.moveToNext() && l.length() < n) {
                JSONObject o = new JSONObject();
                o.put("ruta", cu.getString(0)).put("nombre", cu.getString(1));
                o.put("fecha", hora(cu.getLong(2) * 1000)).put("tamaño", tam(cu.getLong(3)));
                o.put("tipo", cu.getInt(4) == 3 ? "video" : "foto");
                l.put(o);
            }
        }
        return new JSONObject().put("fotos", l).put("nota", "para tenerlas en el servidor: movil traer <ruta>");
    }

    private static String token(Context c) { return MovilService.prefs(c).getString("token", ""); }

    /** Sube un archivo del móvil al servidor en streaming (sin límite de tamaño). */
    private static JSONObject traer(Context c, String ruta) throws Exception {
        File f = new File(ruta.startsWith("/") ? ruta : Environment.getExternalStorageDirectory() + "/" + ruta);
        if (!f.isFile()) throw new Exception("No existe el archivo " + f);
        if (!f.canRead()) throw new Exception("No se puede leer " + f + " (falta el permiso de «Todos los archivos»)");
        HttpURLConnection h = (HttpURLConnection) new URL(ActualizadorPlugin.SERVIDOR + "/api/movil/subir?name=" + URLEncoder.encode(f.getName(), "UTF-8")).openConnection();
        h.setRequestMethod("POST");
        h.setDoOutput(true);
        h.setRequestProperty("Authorization", "Bearer " + token(c));
        h.setRequestProperty("Content-Type", "application/octet-stream");
        h.setFixedLengthStreamingMode(f.length());
        h.setConnectTimeout(20000);
        h.setReadTimeout(0);
        try (InputStream in = new FileInputStream(f); OutputStream out = h.getOutputStream()) {
            byte[] buf = new byte[256 * 1024]; int r;
            while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
        }
        int code = h.getResponseCode();
        String cuerpo = leer(code < 400 ? h.getInputStream() : h.getErrorStream());
        h.disconnect();
        if (code >= 400) throw new Exception("El servidor rechazó la subida (" + code + "): " + cuerpo);
        JSONObject r = new JSONObject(cuerpo);
        return new JSONObject().put("texto", "Copiado al servidor: " + r.optString("ruta") + " (" + tam(r.optLong("bytes")) + ")").put("ruta", r.optString("ruta"));
    }

    private static String leer(InputStream in) throws Exception {
        if (in == null) return "";
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int r;
        while ((r = in.read(buf)) > 0) b.write(buf, 0, r);
        in.close();
        return b.toString("UTF-8");
    }

    /** Baja al móvil un archivo del servidor (enlace de un solo uso que prepara el backend). */
    private static JSONObject poner(Context c, JSONObject a) throws Exception {
        String nombre = new File(a.optString("nombre", "archivo")).getName();
        String carpeta = a.optString("carpeta", "");
        HttpURLConnection h = (HttpURLConnection) new URL(a.getString("url")).openConnection();
        h.setConnectTimeout(20000);
        h.setReadTimeout(120000);
        if (h.getResponseCode() >= 400) throw new Exception("No se pudo bajar el archivo (" + h.getResponseCode() + ")");
        String donde;
        if (Permisos.archivos(c) || Build.VERSION.SDK_INT < 29) {
            File d = carpeta.isEmpty() ? new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Jarvis")
                : new File(carpeta.startsWith("/") ? carpeta : Environment.getExternalStorageDirectory() + "/" + carpeta);
            if (!d.isDirectory() && !d.mkdirs()) throw new Exception("No se pudo crear " + d);
            File f = new File(d, nombre);
            for (int i = 1; f.exists(); i++) f = new File(d, nombre.replaceFirst("(\\.[^.]*)?$", " (" + i + ")$1"));
            try (InputStream in = h.getInputStream(); OutputStream out = new FileOutputStream(f)) { copiar(in, out); }
            donde = f.getPath();
        } else {
            // sin «Todos los archivos»: a Descargas/Jarvis por MediaStore (no necesita permiso)
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, nombre);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Jarvis");
            Uri u = c.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (u == null) throw new Exception("No se pudo crear el archivo en Descargas");
            try (InputStream in = h.getInputStream(); OutputStream out = c.getContentResolver().openOutputStream(u)) { copiar(in, out); }
            donde = "Descargas/Jarvis/" + nombre;
        }
        h.disconnect();
        return ok("Guardado en el móvil: " + donde);
    }

    private static void copiar(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[256 * 1024]; int r;
        while ((r = in.read(buf)) > 0) out.write(buf, 0, r);
    }

    // ===================================================================== avisos, voz, hardware

    private static int avisoId = 8000;

    private static JSONObject aviso(Context c, String texto, String titulo) throws Exception {
        requiere(c, "notificaciones (avisos)", Permisos.tiene(c, Permisos.avisos()));
        MovilService.crearCanales(c);
        Notification n = new androidx.core.app.NotificationCompat.Builder(c, MovilService.CANAL_AVISOS)
            .setSmallIcon(R.drawable.ic_noti_jarvis)
            .setContentTitle(titulo.isEmpty() ? "Jarvis" : titulo)
            .setContentText(texto)
            .setStyle(new androidx.core.app.NotificationCompat.BigTextStyle().bigText(texto))
            .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(MovilService.abrirApp(c))
            .build();
        ((NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE)).notify(avisoId++, n);
        return ok("Aviso enviado al móvil");
    }

    private static JSONObject hablar(Context c, String texto) throws Exception {
        if (texto.isEmpty()) throw new Exception("Falta el texto");
        CountDownLatch listo = new CountDownLatch(1), fin = new CountDownLatch(1);
        AtomicReference<Integer> estado = new AtomicReference<>(-1);
        AtomicReference<TextToSpeech> ref = new AtomicReference<>();
        MAIN.post(() -> ref.set(new TextToSpeech(c, s -> { estado.set(s); listo.countDown(); })));
        if (!listo.await(10, TimeUnit.SECONDS) || estado.get() != TextToSpeech.SUCCESS) throw new Exception("El motor de voz del móvil no arrancó");
        TextToSpeech tts = ref.get();
        try {
            tts.setLanguage(new Locale("es", "ES"));
            tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) {}
                @Override public void onDone(String id) { fin.countDown(); }
                @Override public void onError(String id) { fin.countDown(); }
            });
            tts.speak(texto, TextToSpeech.QUEUE_FLUSH, null, "jarvis");
            fin.await(Math.min(300, 10 + texto.length() / 8), TimeUnit.SECONDS);
        } finally { tts.shutdown(); }
        return ok("Dicho en voz alta");
    }

    @SuppressWarnings("deprecation")
    private static JSONObject vibrar(Context c, int ms) throws Exception {
        Vibrator v = (Vibrator) c.getSystemService(Context.VIBRATOR_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(Math.max(50, Math.min(ms, 5000)), VibrationEffect.DEFAULT_AMPLITUDE));
        else v.vibrate(ms);
        return ok("Vibrando");
    }

    private static JSONObject linterna(Context c, boolean on) throws Exception {
        CameraManager cm = (CameraManager) c.getSystemService(Context.CAMERA_SERVICE);
        for (String id : cm.getCameraIdList()) {
            Boolean flash = cm.getCameraCharacteristics(id).get(CameraCharacteristics.FLASH_INFO_AVAILABLE);
            if (Boolean.TRUE.equals(flash)) { cm.setTorchMode(id, on); return ok(on ? "Linterna encendida" : "Linterna apagada"); }
        }
        throw new Exception("Este móvil no tiene linterna");
    }

    private static JSONObject volumen(Context c, int nivel, String tipo) throws Exception {
        AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        int s;
        switch (norm(tipo)) {
            case "timbre": s = AudioManager.STREAM_RING; break;
            case "alarma": s = AudioManager.STREAM_ALARM; break;
            case "llamada": s = AudioManager.STREAM_VOICE_CALL; break;
            case "notificaciones": s = AudioManager.STREAM_NOTIFICATION; break;
            default: s = AudioManager.STREAM_MUSIC;
        }
        int max = am.getStreamMaxVolume(s);
        am.setStreamVolume(s, Math.round(max * Math.max(0, Math.min(100, nivel)) / 100f), AudioManager.FLAG_SHOW_UI);
        return ok("Volumen de " + tipo + " al " + nivel + " %");
    }

    private static JSONObject brillo(Context c, int nivel) throws Exception {
        ContentResolver cr = c.getContentResolver();
        if (nivel < 0) {
            int b = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS, -1);
            int auto = Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, 0);
            return new JSONObject().put("brillo", Math.round(b * 100 / 255f)).put("automatico", auto == 1);
        }
        if (!Settings.System.canWrite(c)) throw new Exception("Falta el permiso «Modificar ajustes del sistema»: Pau tiene que darlo en Jarvis → Ajustes → «Este móvil para tus IAs».");
        Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, 0);
        Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS, Math.round(Math.max(0, Math.min(100, nivel)) * 255 / 100f));
        return ok("Brillo al " + nivel + " %");
    }

    private static JSONObject noMolestar(Context c, String modo) throws Exception {
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        String[] nombresModo = {"?", "desactivado", "solo prioritarias", "silencio total", "solo alarmas"};
        if (modo.isEmpty()) { int f = nm.getCurrentInterruptionFilter(); return ok("No molestar: " + (f >= 0 && f < nombresModo.length ? nombresModo[f] : "?")); }
        if (!nm.isNotificationPolicyAccessGranted()) throw new Exception("Falta el permiso «Acceso a No molestar»: Pau tiene que darlo en Jarvis → Ajustes → «Este móvil para tus IAs».");
        int f;
        switch (norm(modo)) {
            case "on": case "si": case "activar": case "prioridad": f = NotificationManager.INTERRUPTION_FILTER_PRIORITY; break;
            case "silencio": case "total": f = NotificationManager.INTERRUPTION_FILTER_NONE; break;
            case "alarmas": f = NotificationManager.INTERRUPTION_FILTER_ALARMS; break;
            default: f = NotificationManager.INTERRUPTION_FILTER_ALL;
        }
        nm.setInterruptionFilter(f);
        return ok("No molestar: " + nombresModo[f]);
    }

    private static JSONObject musica(Context c, String accion) throws Exception {
        AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        int k;
        switch (norm(accion)) {
            case "play": case "reproducir": case "seguir": k = KeyEvent.KEYCODE_MEDIA_PLAY; break;
            case "siguiente": k = KeyEvent.KEYCODE_MEDIA_NEXT; break;
            case "anterior": k = KeyEvent.KEYCODE_MEDIA_PREVIOUS; break;
            case "alternar": k = KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE; break;
            default: k = KeyEvent.KEYCODE_MEDIA_PAUSE;
        }
        am.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_DOWN, k));
        am.dispatchMediaKeyEvent(new KeyEvent(KeyEvent.ACTION_UP, k));
        return ok("Música: " + accion);
    }

    @SuppressWarnings("deprecation")
    private static JSONObject wifi(Context c) throws Exception {
        WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        JSONObject o = new JSONObject().put("wifi_encendido", wm.isWifiEnabled());
        WifiInfo wi = wm.getConnectionInfo();
        if (wi != null && wi.getNetworkId() != -1) {
            o.put("red", wi.getSSID().replace("\"", "")).put("señal_dbm", wi.getRssi()).put("velocidad_mbps", wi.getLinkSpeed());
        }
        o.put("nota", "Android no deja a las apps encender/apagar el wifi: para eso `movil ajustes wifi` y tocar en pantalla");
        return o;
    }

    private static JSONObject bluetooth(Context c) throws Exception {
        BluetoothManager bm = (BluetoothManager) c.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter ad = bm != null ? bm.getAdapter() : null;
        if (ad == null) throw new Exception("Este móvil no tiene Bluetooth");
        JSONObject o = new JSONObject().put("encendido", ad.isEnabled());
        AudioManager am = (AudioManager) c.getSystemService(Context.AUDIO_SERVICE);
        o.put("auriculares_bluetooth", am.isBluetoothA2dpOn());
        return o;
    }

    private static JSONObject sensores(Context c) throws Exception {
        SensorManager sm = (SensorManager) c.getSystemService(Context.SENSOR_SERVICE);
        JSONObject o = new JSONObject();
        int[][] tipos = {{Sensor.TYPE_LIGHT, 0}, {Sensor.TYPE_PROXIMITY, 0}, {Sensor.TYPE_PRESSURE, 0}, {Sensor.TYPE_AMBIENT_TEMPERATURE, 0}, {Sensor.TYPE_ACCELEROMETER, 0}, {Sensor.TYPE_STEP_COUNTER, 0}};
        String[] nom = {"luz_lux", "proximidad_cm", "presion_hpa", "temperatura_ambiente_c", "acelerometro", "pasos_desde_reinicio"};
        for (int i = 0; i < tipos.length; i++) {
            Sensor s = sm.getDefaultSensor(tipos[i][0]);
            if (s == null) continue;
            AtomicReference<float[]> r = new AtomicReference<>();
            CountDownLatch l = new CountDownLatch(1);
            SensorEventListener sl = new SensorEventListener() {
                @Override public void onSensorChanged(SensorEvent e) { r.set(e.values.clone()); l.countDown(); }
                @Override public void onAccuracyChanged(Sensor s2, int a) {}
            };
            sm.registerListener(sl, s, SensorManager.SENSOR_DELAY_NORMAL, MAIN);
            l.await(2, TimeUnit.SECONDS);
            sm.unregisterListener(sl);
            float[] v = r.get();
            if (v == null) continue;
            if (tipos[i][0] == Sensor.TYPE_ACCELEROMETER) {
                o.put(nom[i], new JSONArray().put(v[0]).put(v[1]).put(v[2]));
                o.put("orientacion", Math.abs(v[2]) > 8 ? (v[2] > 0 ? "boca arriba (sobre una mesa)" : "boca abajo") : Math.abs(v[1]) > Math.abs(v[0]) ? "vertical" : "horizontal");
            } else o.put(nom[i], v[0]);
        }
        return o;
    }

    private static JSONObject portapapeles(Context c, String texto) throws Exception {
        enMain(() -> {
            ((ClipboardManager) c.getSystemService(Context.CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Jarvis", texto));
            return true;
        });
        return ok("Copiado al portapapeles del móvil");
    }

    private static JSONObject shell(String cmd) throws Exception {
        if (cmd.isEmpty()) throw new Exception("Falta el comando");
        Process p = new ProcessBuilder("sh", "-c", cmd).redirectErrorStream(true).start();
        StringBuilder sb = new StringBuilder();
        try (InputStream in = p.getInputStream()) {
            byte[] buf = new byte[8192]; int r;
            while ((r = in.read(buf)) > 0 && sb.length() < 200_000) sb.append(new String(buf, 0, r, "UTF-8"));
        }
        if (!p.waitFor(100, TimeUnit.SECONDS)) { p.destroyForcibly(); sb.append("\n(cortado: más de 100 s)"); }
        return new JSONObject().put("salida", sb.toString()).put("codigo", p.isAlive() ? -1 : p.exitValue());
    }
}

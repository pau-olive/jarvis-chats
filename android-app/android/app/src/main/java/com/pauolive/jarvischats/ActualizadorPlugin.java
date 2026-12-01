package com.pauolive.jarvischats;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Actualizaciones de Jarvis Chats.
 *
 * 1) Web «en caliente», sin reinstalar: el backend publica /jc-web.json (lo genera vite.config.ts) con la lista
 *    de ficheros de la web y su sha256. Si hay una build distinta, se descarga en segundo plano a
 *    files/jc-web/<build>/ (copiando del disco lo que no ha cambiado) y se sirve desde ahí con
 *    bridge.setServerBasePath(): el origen sigue siendo https://localhost, así que localStorage (token,
 *    preferencias) se conserva. Se aplica al arrancar la app o al pulsar «Recargar» en el aviso.
 *    Seguridad: una build nueva queda «a prueba» hasta que la web llama a confirmar(); si no lo hace
 *    (pantalla en blanco, error), se vuelve a la anterior y esa build no se vuelve a intentar.
 *    Cuando se instala una APK nueva, Capacitor descarta la ruta guardada (isNewBinary) y se usa la web
 *    empaquetada en la APK; aquí también se borran las descargas viejas.
 * 2) APK nueva (cambios nativos): lee /d/<token>/version.json que publica deploy/build-apk.sh y lo
 *    devuelve a la web para que muestre «Nueva versión · Actualizar» (abrir() lanza la descarga).
 */
@CapacitorPlugin(name = "Actualizador")
public class ActualizadorPlugin extends Plugin {

    private static final String TAG = "JcActualizador";
    /** Versión de la API nativa que ofrece la APK. La web declara en jc-web.json la mínima que necesita. */
    static final int API_NATIVA = 1;
    static final String SERVIDOR = BuildConfig.JC_SERVIDOR;
    static final String VERSION_APK = SERVIDOR + "/descargas/" + ("control".equals(BuildConfig.FLAVOR) ? "version-control.json" : "version.json");

    private static final String PREFS = "JcActualizador";
    private static final String CAP_PREFS = com.getcapacitor.plugin.WebView.WEBVIEW_PREFS_NAME;
    private static final String CAP_PATH = com.getcapacitor.plugin.WebView.CAP_SERVER_PATH;
    private static final long CONFIRMAR_MS = 25000;
    private static final long COMPROBAR_CADA_MS = 10 * 60 * 1000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean buscando = false;
    private volatile long ultimaBusqueda = 0;
    private volatile JSObject apk = null;

    // ---------- arranque ----------

    @Override
    public void load() {
        // Corre antes de que el Bridge cargue la web: aquí se puede cambiar la ruta guardada.
        try {
            SharedPreferences p = prefs();
            SharedPreferences cap = getContext().getSharedPreferences(CAP_PREFS, Activity.MODE_PRIVATE);
            long vc = versionCode();
            if (p.getLong("apkVersionCode", -1) != vc) {
                // APK recién instalada/actualizada: manda la web que trae dentro; fuera descargas viejas.
                p.edit().clear().putLong("apkVersionCode", vc).apply();
                cap.edit().putString(CAP_PATH, "").apply();
                borrarDescargas(null);
                Log.i(TAG, "APK nueva (" + vc + "): se usa la web empaquetada");
            } else {
                String aPrueba = p.getString("aPrueba", null);
                if (aPrueba != null) {
                    // La última build aplicada nunca confirmó: vuelta a la anterior y a la lista negra.
                    Log.w(TAG, "build " + aPrueba + " sin confirmar: se descarta");
                    descartar(aPrueba);
                } else {
                    String lista = p.getString("lista", null);
                    File dir = lista != null ? dirBuild(lista) : null;
                    if (dir != null && new File(dir, "index.html").exists()) {
                        // Hay una build descargada: se aplica en este arranque, a prueba.
                        p.edit().putString("aPrueba", lista).putString("anterior", cap.getString(CAP_PATH, "")).remove("lista").apply();
                        cap.edit().putString(CAP_PATH, dir.getAbsolutePath()).apply();
                        Log.i(TAG, "aplicando al arrancar la build " + lista);
                        vueltaAtrasSiNoConfirma(lista);
                    }
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "load", e);
        }
        buscarEnSegundoPlano(true);
    }

    @Override
    protected void handleOnResume() {
        buscarEnSegundoPlano(false);
    }

    // ---------- API para la web ----------

    /** {versionCode, versionName, api, web:{actual, lista}, apk:{versionCode, versionName, url}|null} */
    @PluginMethod
    public void estado(PluginCall call) {
        JSObject r = new JSObject();
        r.put("versionCode", versionCode());
        r.put("versionName", versionName());
        r.put("api", API_NATIVA);
        JSObject web = new JSObject();
        web.put("actual", buildActual());
        String lista = prefs().getString("lista", null);
        web.put("lista", lista != null && new File(dirBuild(lista), "index.html").exists() ? lista : null);
        r.put("web", web);
        r.put("apk", apk);
        call.resolve(r);
        buscarEnSegundoPlano(false);
    }

    /** Aplica ya la build descargada (recarga la web). Queda a prueba hasta confirmar(). */
    @PluginMethod
    public void aplicar(PluginCall call) {
        SharedPreferences p = prefs();
        String lista = p.getString("lista", null);
        File dir = lista != null ? dirBuild(lista) : null;
        if (dir == null || !new File(dir, "index.html").exists()) {
            call.reject("No hay ninguna versión descargada");
            return;
        }
        SharedPreferences cap = getContext().getSharedPreferences(CAP_PREFS, Activity.MODE_PRIVATE);
        p.edit().putString("aPrueba", lista).putString("anterior", cap.getString(CAP_PATH, "")).remove("lista").apply();
        cap.edit().putString(CAP_PATH, dir.getAbsolutePath()).apply();
        call.resolve();
        main.post(() -> bridge.setServerBasePath(dir.getAbsolutePath()));
        vueltaAtrasSiNoConfirma(lista);
    }

    /** Si la build a prueba no confirma a tiempo, se vuelve a la anterior sin esperar a reiniciar. */
    private void vueltaAtrasSiNoConfirma(final String build) {
        main.postDelayed(() -> {
            if (build.equals(prefs().getString("aPrueba", null))) {
                Log.w(TAG, "build " + build + " no confirmó en " + CONFIRMAR_MS + " ms: vuelta atrás");
                String ant = descartar(build);
                if (ant.isEmpty()) bridge.setServerAssetPath("public"); else bridge.setServerBasePath(ant);
            }
        }, CONFIRMAR_MS);
    }

    /** La web arrancó bien: la build a prueba pasa a ser la buena. */
    @PluginMethod
    public void confirmar(PluginCall call) {
        SharedPreferences p = prefs();
        String aPrueba = p.getString("aPrueba", null);
        if (aPrueba != null) {
            p.edit().remove("aPrueba").remove("anterior").apply();
            Log.i(TAG, "build " + aPrueba + " confirmada");
            final String actual = aPrueba;
            new Thread(() -> borrarDescargas(actual)).start();
        }
        call.resolve();
    }

    /** Abre una URL fuera de la app (la descarga de la APK, en el navegador). */
    @PluginMethod
    public void abrir(PluginCall call) {
        String url = call.getString("url");
        if (url == null || !url.startsWith("https://")) {
            call.reject("URL no válida");
            return;
        }
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo abrir: " + e.getMessage());
        }
    }

    // ---------- búsqueda y descarga ----------

    private void buscarEnSegundoPlano(boolean forzar) {
        long ahora = System.currentTimeMillis();
        if (buscando || (!forzar && ahora - ultimaBusqueda < COMPROBAR_CADA_MS)) return;
        buscando = true;
        ultimaBusqueda = ahora;
        new Thread(() -> {
            try {
                comprobarApk();
            } catch (Exception e) {
                Log.i(TAG, "version.json: " + e.getMessage());
            }
            try {
                comprobarWeb();
            } catch (Exception e) {
                Log.i(TAG, "jc-web.json: " + e.getMessage());
            } finally {
                buscando = false;
            }
        }, "jc-actualizador").start();
    }

    private void comprobarApk() throws Exception {
        JSONObject v = new JSONObject(new String(bajar(VERSION_APK + "?t=" + System.currentTimeMillis()), "UTF-8"));
        JSObject a = new JSObject();
        a.put("versionCode", v.optLong("versionCode", 0));
        a.put("versionName", v.optString("versionName", ""));
        a.put("url", v.optString("url", ""));
        a.put("size", v.optLong("size", 0));
        apk = a;
    }

    private void comprobarWeb() throws Exception {
        JSONObject m = new JSONObject(new String(bajar(SERVIDOR + "/jc-web.json?t=" + System.currentTimeMillis()), "UTF-8"));
        String build = m.getString("build");
        if (!build.matches("[A-Za-z0-9_-]{1,64}")) throw new IOException("build rara");
        if (m.optInt("api", 0) > API_NATIVA) {
            Log.i(TAG, "la web " + build + " pide una APK más nueva (api " + m.optInt("api") + ")");
            return;
        }
        SharedPreferences p = prefs();
        if (build.equals(buildActual()) || build.equals(p.getString("lista", null)) || build.equals(p.getString("aPrueba", null))) return;
        if (p.getStringSet("malas", new HashSet<>()).contains(build)) return;

        // Ficheros que ya tenemos (web actual o empaquetada), por hash, para no bajarlos otra vez.
        Map<String, String> locales = indiceLocal();
        File base = new File(getContext().getFilesDir(), "jc-web");
        File tmp = new File(base, build + ".tmp");
        borrar(tmp);
        if (!tmp.mkdirs()) throw new IOException("no se pudo crear " + tmp);
        JSONArray files = m.getJSONArray("files");
        int bajados = 0;
        for (int i = 0; i < files.length(); i++) {
            JSONObject f = files.getJSONObject(i);
            String rel = f.getString("p");
            String hash = f.getString("h");
            if (rel.startsWith("/") || rel.contains("..") || rel.contains("\\")) throw new IOException("ruta rara " + rel);
            File dst = new File(tmp, rel);
            File padre = dst.getParentFile();
            if (padre != null) padre.mkdirs();
            byte[] datos = null;
            String origen = locales.get(hash);
            if (origen != null) {
                try { datos = leerLocal(origen); } catch (IOException e) { datos = null; }
                if (datos != null && !hash.equals(sha256(datos))) datos = null;
            }
            if (datos == null) {
                datos = bajar(SERVIDOR + "/" + codificar(rel) + "?b=" + build);
                bajados++;
                if (!hash.equals(sha256(datos))) throw new IOException("hash distinto en " + rel);
            }
            try (OutputStream o = new FileOutputStream(dst)) { o.write(datos); }
        }
        // cordova.js / cordova_plugins.js los añade «cap sync» a la web empaquetada; se copian tal cual.
        for (String extra : new String[] { "cordova.js", "cordova_plugins.js" }) {
            File dst = new File(tmp, extra);
            if (dst.exists()) continue;
            try { byte[] d = leerLocal("asset:public/" + extra); try (OutputStream o = new FileOutputStream(dst)) { o.write(d); } } catch (IOException ignored) {}
        }
        if (!new File(tmp, "index.html").exists()) throw new IOException("sin index.html");
        File fin = dirBuild(build);
        borrar(fin);
        if (!tmp.renameTo(fin)) throw new IOException("no se pudo renombrar");
        String vieja = p.getString("lista", null);
        p.edit().putString("lista", build).apply();
        if (vieja != null && !vieja.equals(build)) borrar(dirBuild(vieja));
        Log.i(TAG, "web " + build + " lista (" + bajados + " ficheros bajados de " + files.length() + ")");
    }

    // ---------- utilidades ----------

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private File dirBuild(String build) {
        return new File(new File(getContext().getFilesDir(), "jc-web"), build);
    }

    /** Carpeta descargada que sirve (o servirá al arrancar) el Bridge; null = la web empaquetada. */
    private String rutaServida() {
        String p = getContext().getSharedPreferences(CAP_PREFS, Activity.MODE_PRIVATE).getString(CAP_PATH, "");
        return p != null && !p.isEmpty() && new File(p, "index.html").exists() ? p : null;
    }

    /** Build que se está sirviendo: la de la carpeta descargada o la empaquetada. */
    private String buildActual() {
        try {
            String path = rutaServida();
            byte[] d;
            if (path != null && path.startsWith("/")) d = leerLocal(path + "/jc-web.json");
            else d = leerLocal("asset:public/jc-web.json");
            return new JSONObject(new String(d, "UTF-8")).optString("build", null);
        } catch (Exception e) {
            return null;
        }
    }

    /** hash -> origen ("asset:public/x" o ruta absoluta) de la web empaquetada y la servida ahora. */
    private Map<String, String> indiceLocal() {
        Map<String, String> r = new HashMap<>();
        indexar(r, "asset:public/");
        String path = rutaServida();
        if (path != null && path.startsWith("/")) indexar(r, path + "/");
        return r;
    }

    private void indexar(Map<String, String> r, String prefijo) {
        try {
            JSONObject m = new JSONObject(new String(leerLocal(prefijo + "jc-web.json"), "UTF-8"));
            JSONArray files = m.getJSONArray("files");
            for (int i = 0; i < files.length(); i++) {
                JSONObject f = files.getJSONObject(i);
                r.put(f.getString("h"), prefijo + f.getString("p"));
            }
        } catch (Exception ignored) {}
    }

    private byte[] leerLocal(String origen) throws IOException {
        InputStream in = origen.startsWith("asset:")
            ? getContext().getAssets().open(origen.substring(6))
            : new FileInputStream(origen);
        try (InputStream i = in) { return leerTodo(i); }
    }

    /** Vuelve a la ruta anterior, apunta la build como mala y devuelve la ruta anterior ("" = empaquetada). */
    private String descartar(String build) {
        SharedPreferences p = prefs();
        String ant = p.getString("anterior", "");
        if (!ant.isEmpty() && !new File(ant, "index.html").exists()) ant = "";
        Set<String> malas = new HashSet<>(p.getStringSet("malas", new HashSet<>()));
        malas.add(build);
        p.edit().remove("aPrueba").remove("anterior").putStringSet("malas", malas).apply();
        getContext().getSharedPreferences(CAP_PREFS, Activity.MODE_PRIVATE).edit().putString(CAP_PATH, ant).apply();
        return ant;
    }

    /** Borra las builds descargadas salvo `menos` y la que esté lista para aplicar. */
    private void borrarDescargas(String menos) {
        File base = new File(getContext().getFilesDir(), "jc-web");
        File[] hijos = base.listFiles();
        if (hijos == null) return;
        String lista = prefs().getString("lista", null);
        for (File h : hijos) {
            String n = h.getName();
            if (n.equals(menos) || n.equals(lista)) continue;
            borrar(h);
        }
    }

    private static void borrar(File f) {
        if (f == null || !f.exists()) return;
        File[] hijos = f.listFiles();
        if (hijos != null) for (File h : hijos) borrar(h);
        f.delete();
    }

    private static byte[] bajar(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setUseCaches(false);
        c.setRequestProperty("Cache-Control", "no-cache");
        try {
            int s = c.getResponseCode();
            if (s != 200) throw new IOException("HTTP " + s + " en " + url);
            try (InputStream in = c.getInputStream()) { return leerTodo(in); }
        } finally {
            c.disconnect();
        }
    }

    private static byte[] leerTodo(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] b = new byte[16384];
        int n;
        while ((n = in.read(b)) > 0) o.write(b, 0, n);
        return o.toByteArray();
    }

    private static String sha256(byte[] d) {
        try {
            byte[] h = MessageDigest.getInstance("SHA-256").digest(d);
            StringBuilder sb = new StringBuilder();
            for (byte x : h) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (Exception e) {
            return "";
        }
    }

    private static String codificar(String rel) {
        StringBuilder sb = new StringBuilder();
        for (String seg : rel.split("/")) {
            if (sb.length() > 0) sb.append('/');
            sb.append(Uri.encode(seg));
        }
        return sb.toString();
    }

    private long versionCode() {
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    private String versionName() {
        try {
            return getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }
}

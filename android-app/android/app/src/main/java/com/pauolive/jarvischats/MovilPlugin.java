package com.pauolive.jarvischats;

import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Ajustes → «Este móvil para tus IAs»: activar/pausar la conexión y pedir cada permiso. */
@CapacitorPlugin(name = "Movil")
public class MovilPlugin extends Plugin {

    @PluginMethod
    public void estado(PluginCall call) {
        JSObject r = new JSObject();
        r.put("activo", MovilService.control(getContext()));
        r.put("avisos", MovilService.avisos(getContext()));
        r.put("conectado", MovilService.conectado);
        r.put("error", MovilService.ultimoError);
        r.put("control_disponible", "control".equals(BuildConfig.FLAVOR));
        r.put("dispositivo", Build.MANUFACTURER + " " + Build.MODEL + " · Android " + Build.VERSION.RELEASE);
        try { r.put("permisos", JSObject.fromJSONObject(Permisos.estado(getContext()))); } catch (Exception e) { r.put("permisos", new JSObject()); }
        call.resolve(r);
    }

    @PluginMethod
    public void activar(PluginCall call) {
        String tok = call.getString("token", "");
        if (tok == null || tok.isEmpty()) { call.reject("Falta la sesión"); return; }
        MovilService.prefs(getContext()).edit().putString("token", tok).putBoolean("activo", true).apply();
        MovilService.refrescar(getContext());
        call.resolve();
    }

    @PluginMethod
    public void desactivar(PluginCall call) {
        MovilService.prefs(getContext()).edit().putBoolean("activo", false).apply();
        MovilService.refrescar(getContext());
        call.resolve();
    }

    /** Avisos «tarea terminada» sí/no. */
    @PluginMethod
    public void avisos(PluginCall call) {
        MovilService.prefs(getContext()).edit().putBoolean("avisos", Boolean.TRUE.equals(call.getBoolean("on", true))).apply();
        MovilService.refrescar(getContext());
        call.resolve();
    }

    /** Chat que hay que abrir porque la app se abrió tocando un aviso (se entrega una vez). */
    @PluginMethod
    public void chatPendiente(PluginCall call) {
        JSObject r = new JSObject();
        r.put("chat", Avisos.chatPendiente);
        Avisos.chatPendiente = null;
        call.resolve(r);
    }

    /** Actualiza el token guardado si la web vuelve a iniciar sesión (sin tocar si está activo o no). */
    @PluginMethod
    public void token(PluginCall call) {
        String tok = call.getString("token", "");
        if (tok != null && !tok.isEmpty()) {
            MovilService.prefs(getContext()).edit().putString("token", tok).apply();
            MovilService.arrancar(getContext());
        }
        call.resolve();
    }

    @PluginMethod
    public void pedir(PluginCall call) {
        String p = call.getString("permiso", "");
        String pkg = getContext().getPackageName();
        Uri app = Uri.parse("package:" + pkg);
        try {
            switch (p) {
                case "avisos": runtime(Permisos.avisos()); break;
                case "sms": runtime(Permisos.SMS); break;
                case "llamadas": runtime(Permisos.llamadas()); break;
                case "contactos": runtime(Permisos.CONTACTOS); break;
                case "calendario": runtime(Permisos.CALENDARIO); break;
                case "ubicacion": runtime(Permisos.UBICACION); break;
                case "fotos": runtime(Permisos.fotos()); break;
                case "ubicacion_siempre":
                    if (Build.VERSION.SDK_INT >= 29) runtime(new String[]{android.Manifest.permission.ACCESS_BACKGROUND_LOCATION});
                    break;
                case "accesibilidad": abrir(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); break;
                case "notificaciones":
                    if (Build.VERSION.SDK_INT >= 30) {
                        Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
                        i.putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, new ComponentName(getContext().getPackageName(), "com.pauolive.jarvischats.Notificaciones").flattenToString());
                        try { abrir(i); break; } catch (Exception ignored) {}
                    }
                    abrir(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
                    break;
                case "archivos":
                    if (Build.VERSION.SDK_INT >= 30) abrir(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, app));
                    else runtime(new String[]{android.Manifest.permission.READ_EXTERNAL_STORAGE, android.Manifest.permission.WRITE_EXTERNAL_STORAGE});
                    break;
                case "superposicion": abrir(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, app)); break;
                case "ajustes_sistema": abrir(new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, app)); break;
                case "no_molestar": abrir(new Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)); break;
                case "bateria": abrir(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, app)); break;
                default: abrir(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app));   // «app»: ajustes restringidos, permisos denegados
            }
            call.resolve();
        } catch (Exception e) {
            try { abrir(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app)); call.resolve(); }
            catch (Exception e2) { call.reject("No se pudo abrir: " + e.getMessage()); }
        }
    }

    private void runtime(String[] ps) {
        List<String> faltan = new ArrayList<>();
        for (String p : ps) if (!Permisos.tiene(getContext(), p)) faltan.add(p);
        if (faltan.isEmpty()) return;
        // si Android ya no muestra el diálogo (denegado dos veces), se abre la ficha de la app para darlo a mano
        boolean puede = false;
        for (String p : faltan) if (ActivityCompat.shouldShowRequestPermissionRationale(getActivity(), p) || !MovilService.prefs(getContext()).getBoolean("pedido:" + p, false)) puede = true;
        for (String p : faltan) MovilService.prefs(getContext()).edit().putBoolean("pedido:" + p, true).apply();
        if (puede) ActivityCompat.requestPermissions(getActivity(), faltan.toArray(new String[0]), 7302);
        else abrir(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName())));
    }

    private void abrir(Intent i) {
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
    }
}

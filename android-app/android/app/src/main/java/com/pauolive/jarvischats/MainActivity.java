package com.pauolive.jarvischats;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin propio (no viene de npm): actualizaciones de la web y aviso de APK nueva
        registerPlugin(ActualizadorPlugin.class);
        // El móvil como dispositivo para las IAs (MovilService + accesibilidad + notificaciones)
        registerPlugin(MovilPlugin.class);
        super.onCreate(savedInstanceState);
        // abierta desde un aviso: la web lo recoge con Movil.chatPendiente()
        String chat = getIntent() != null ? getIntent().getStringExtra(Avisos.EXTRA_CHAT) : null;
        if (chat != null) Avisos.chatPendiente = chat;
        MovilService.arrancar(this);
        // «Atrás» (botón o gesto de Android 13+): lo decide la web; nunca cierra la app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { atras(); }
        });
    }

    /**
     * Qué hace «atrás» lo decide la web (window.jcAtras, en web/src/atras.ts): cierra lo que haya abierto
     * encima (visor, hojas, menús…) o vuelve de un chat a la lista. Si no queda nada que cerrar, la app se va
     * a segundo plano como cualquier app de chat (moveTaskToBack), nunca se cierra: al volver sigue igual.
     * Así el comportamiento viaja en la web, que se actualiza sola dentro de la APK.
     */
    private void atras() {
        WebView w = getBridge() != null ? getBridge().getWebView() : null;
        if (w == null) { moveTaskToBack(true); return; }
        w.evaluateJavascript(
            "(function(){try{return !!(window.jcAtras&&window.jcAtras())}catch(e){return false}})()",
            valor -> { if (!"true".equals(valor)) moveTaskToBack(true); });
    }

    /** Para no avisar de «tarea terminada» si estás mirando la app. */
    static volatile boolean visible = false;

    @Override
    public void onPause() {
        visible = false;
        super.onPause();
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        // app ya abierta: tocar el aviso lleva directo al chat
        String chat = intent != null ? intent.getStringExtra(Avisos.EXTRA_CHAT) : null;
        if (chat != null && getBridge() != null) {
            String js = "location.hash='#/c/'+encodeURIComponent(" + org.json.JSONObject.quote(chat) + ")";
            getBridge().getWebView().post(() -> getBridge().getWebView().evaluateJavascript(js, null));
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
        MovilService.arrancar(this);   // si el sistema lo había parado, al abrir la app vuelve
    }
}

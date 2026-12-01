package com.pauolive.jarvischats;

import android.accessibilityservice.AccessibilityService;
import android.view.accessibility.AccessibilityEvent;

/** Servicio de accesibilidad: lo usa Comandos para leer la pantalla, tocar, escribir y hacer capturas. */
public class Accesibilidad extends AccessibilityService {
    static volatile Accesibilidad yo;
    static volatile String appActual = "";

    @Override protected void onServiceConnected() {
        yo = this;
        MovilService.arrancar(this);   // si el sistema había matado la conexión, vuelve con esto
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent e) {
        if (e != null && e.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && e.getPackageName() != null) {
            appActual = e.getPackageName().toString();
        }
    }

    @Override public void onInterrupt() {}

    @Override public boolean onUnbind(android.content.Intent i) { yo = null; return super.onUnbind(i); }

    @Override public void onDestroy() { yo = null; super.onDestroy(); }
}

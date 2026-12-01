package com.pauolive.jarvischats;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Al encender el móvil o actualizar la app, vuelve a conectar con el servidor (si está activado). */
public class Arranque extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) { MovilService.arrancar(c); }
}

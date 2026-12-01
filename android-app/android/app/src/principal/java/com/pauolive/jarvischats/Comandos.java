package com.pauolive.jarvischats;

import android.content.Context;
import org.json.JSONObject;

/** En la app «Jarvis» normal no hay control del móvil: está en la app aparte «Jarvis Control». */
final class Comandos {
    private Comandos() {}
    static Object ejecutar(Context c, String cmd, JSONObject a) throws Exception {
        throw new Exception("El control del móvil está en la app «Jarvis Control» (Jarvis → Ajustes → «Este móvil para tus IAs»).");
    }
}

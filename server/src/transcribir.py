#!/usr/bin/env python3
"""Transcriptor de notas de voz con faster-whisper (CPU, int8).

Modo servidor (lo usa server/src/transcribir.ts):
    transcribir.py --servidor <modelo>
  Carga el modelo UNA vez, escribe {"ready": true, "load": s} y luego atiende peticiones por stdin,
  una por línea: {"audio": "/ruta", "lang": "es"} → {"text": ..., "duration": s, "lang": ..., "model": ..., "secs": s}.
  Termina al cerrarse stdin (el backend lo cierra tras unos minutos sin uso: nada queda residente).

Modo suelto (pruebas): transcribir.py <audio> [modelo] [idioma]
"""
import json
import os
import sys
import time


def cargar(modelo: str):
    from faster_whisper import WhisperModel

    hilos = int(os.environ.get("JC_WHISPER_THREADS", "8"))
    return WhisperModel(modelo, device="cpu", compute_type="int8", cpu_threads=hilos)


def transcribir(m, modelo: str, audio: str, idioma: str) -> dict:
    t0 = time.time()
    segs, info = m.transcribe(
        audio,
        language=idioma or None,
        beam_size=5,
        vad_filter=True,
        condition_on_previous_text=False,
    )
    texto = " ".join(s.text.strip() for s in segs).strip()
    return {
        "text": texto,
        "duration": round(float(info.duration or 0), 2),
        "lang": info.language,
        "model": modelo,
        "secs": round(time.time() - t0, 2),
    }


def emitir(obj: dict) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def servidor(modelo: str) -> int:
    t0 = time.time()
    try:
        m = cargar(modelo)
    except Exception as e:  # noqa: BLE001
        emitir({"ready": False, "error": f"{type(e).__name__}: {e}"})
        return 1
    emitir({"ready": True, "load": round(time.time() - t0, 2), "model": modelo})
    for linea in sys.stdin:
        linea = linea.strip()
        if not linea:
            continue
        try:
            p = json.loads(linea)
            emitir(transcribir(m, modelo, p["audio"], p.get("lang") or "es"))
        except Exception as e:  # noqa: BLE001 — cualquier fallo se devuelve como JSON y el proceso sigue
            emitir({"error": f"{type(e).__name__}: {e}"})
    return 0


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--servidor":
        return servidor(sys.argv[2] if len(sys.argv) > 2 else "base")
    if len(sys.argv) < 2:
        emitir({"error": "Falta el audio"})
        return 2
    modelo = sys.argv[2] if len(sys.argv) > 2 else "base"
    t0 = time.time()
    try:
        r = transcribir(cargar(modelo), modelo, sys.argv[1], sys.argv[3] if len(sys.argv) > 3 else "es")
        r["load_and_run"] = round(time.time() - t0, 2)
        emitir(r)
        return 0
    except Exception as e:  # noqa: BLE001
        emitir({"error": f"{type(e).__name__}: {e}"})
        return 1


if __name__ == "__main__":
    sys.exit(main())

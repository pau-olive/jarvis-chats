"""Capturas de la interfaz en modo mock. Uso: python3 scripts/capturas.py [url_base] [solo]
Necesita la web servida (p. ej. python3 -m http.server -d dist 4789)."""
import sys, time
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4789/'
SOLO = sys.argv[2] if len(sys.argv) > 2 else ''
import os
OUT = os.environ.get('CAPTURAS_DIR', 'capturas')
os.makedirs(OUT, exist_ok=True)
URL = BASE + '?mock=1'

def ctx(b, scheme, movil, token=True):
    c = b.new_context(
        viewport={'width': 390, 'height': 844} if movil else {'width': 1440, 'height': 900},
        device_scale_factor=2 if movil else 1, color_scheme=scheme, is_mobile=movil, has_touch=movil, locale='es-ES',
    )
    if token:
        c.add_init_script("localStorage.setItem('jc.token','demo-token')")
    return c

def shot(p, nombre):
    p.wait_for_timeout(450)
    p.screenshot(path=f'{OUT}/{nombre}.png')
    print('ok', nombre)

def run():
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        for scheme in ['light', 'dark']:
            s = 'claro' if scheme == 'light' else 'oscuro'
            if SOLO and SOLO not in ('movil', s):
                pass
            # ---------- móvil ----------
            c = ctx(b, scheme, True, token=False); p = c.new_page()
            p.goto(URL); shot(p, f'movil-{s}-01-login')
            c.close()
            c = ctx(b, scheme, True); p = c.new_page()
            p.goto(URL); p.wait_for_selector('.row'); shot(p, f'movil-{s}-02-lista')
            p.goto(URL + '#/c/demo-op'); p.wait_for_selector('.msg-asst')
            p.wait_for_timeout(300)
            p.evaluate("document.querySelector('.chat-scroll').scrollTop = 0")
            shot(p, f'movil-{s}-03-chat-arriba')
            p.click('.tools .row-btn >> nth=0'); p.wait_for_timeout(200)
            p.click('.think .row-btn'); p.wait_for_timeout(200)
            shot(p, f'movil-{s}-04-chat-desplegado')
            p.evaluate("document.querySelector('.chat-scroll').scrollTop = 1e6")
            shot(p, f'movil-{s}-05-permiso')
            p.goto(URL + '#/c/demo-q'); p.wait_for_selector('.question')
            p.evaluate("document.querySelector('.chat-scroll').scrollTop = 1e6")
            p.click('.q-opt >> nth=3'); p.click('.q-opt >> nth=5')
            shot(p, f'movil-{s}-06-pregunta')
            p.goto(URL + '#/nuevo'); p.wait_for_selector('.nc-greet'); shot(p, f'movil-{s}-07-nuevo')
            p.click('.chip'); p.wait_for_selector('.sheet-layer.is-visible'); shot(p, f'movil-{s}-08-selector')
            p.keyboard.press('Escape')
            p.goto(URL + '#/c/demo-j'); p.wait_for_selector('.msg-asst')
            p.fill('.composer textarea', 'Revisa el scraper, y si hace falta pide permiso')
            p.click('.send'); p.wait_for_timeout(5200); shot(p, f'movil-{s}-09-streaming')
            p.wait_for_selector('.perm .btn-primary', timeout=20000); p.wait_for_timeout(200)
            p.evaluate("document.querySelector('.chat-scroll').scrollTop = 1e6")
            shot(p, f'movil-{s}-10-permiso-vivo')
            p.goto(URL + '#/nuevo'); p.wait_for_selector('.nc-greet')
            p.fill('.composer textarea', '¿Cómo hago el scraper asíncrono en Python?')
            p.click('.send'); p.wait_for_selector('.chat .msg-user'); p.wait_for_timeout(5600)
            shot(p, f'movil-{s}-09b-streaming-texto')
            p.wait_for_timeout(9000); shot(p, f'movil-{s}-09c-respuesta-final')
            p.goto(URL + '#/c/demo-ia'); p.wait_for_selector('.waking'); shot(p, f'movil-{s}-11-despertando')
            p.goto(URL + '#/c/demo-err'); p.wait_for_selector('.err-part'); shot(p, f'movil-{s}-12-error')
            c.close()
            # ---------- escritorio ----------
            c = ctx(b, scheme, False); p = c.new_page()
            p.goto(URL + '#/c/demo-op'); p.wait_for_selector('.msg-asst'); p.wait_for_timeout(300)
            p.evaluate("document.querySelector('.chat-scroll').scrollTop = 0")
            shot(p, f'escritorio-{s}-01-chat')
            p.evaluate("document.querySelector('.chat-scroll').scrollTop = 1e6")
            shot(p, f'escritorio-{s}-02-permiso')
            p.goto(URL + '#/c/demo-q'); p.wait_for_selector('.question'); shot(p, f'escritorio-{s}-03-pregunta')
            p.goto(URL + '#/nuevo'); p.wait_for_selector('.nc-greet'); shot(p, f'escritorio-{s}-04-nuevo')
            p.click('.chip'); p.wait_for_selector('.sheet-layer.is-visible'); shot(p, f'escritorio-{s}-05-selector')
            c.close()
        b.close()

run()

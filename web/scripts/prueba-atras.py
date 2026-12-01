"""El botón «atrás» del móvil (390 px), en modo mock: comprueba qué cierra en cada pantalla.
Uso: python3 scripts/prueba-atras.py [url_base]   (necesita la web servida: python3 -m http.server -d dist 4789)

Simula lo que hace la APK: MainActivity llama a window.jcAtras() y, si devuelve false, manda la app a
segundo plano (moveTaskToBack). Aquí false = «se iría a segundo plano».
"""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:4789/'
URL = BASE + '?mock=1'
fallos = []

def ok(nombre, cond, detalle=''):
    print(('OK   ' if cond else 'FALLO') + ' ' + nombre + (' — ' + detalle if detalle else ''), flush=True)
    if not cond:
        fallos.append(nombre)

def run():
    with sync_playwright() as pw:
        b = pw.chromium.launch()
        c = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, locale='es-ES')
        c.add_init_script("localStorage.setItem('jc.token','demo-token')")
        p = c.new_page()
        atras = lambda: p.evaluate('window.jcAtras()')          # lo que llama MainActivity
        hash_ = lambda: p.evaluate('location.hash') or '#/'
        hojas = lambda: p.locator('.sheet-layer').count()
        visor = lambda: p.locator('.visor').count()

        p.goto(URL); p.wait_for_selector('.row')

        # 1 · lista: no hay nada que cerrar → la APK se va a segundo plano
        ok('lista: «atrás» manda la app a segundo plano', atras() is False)
        ok('lista: sigue en la lista', hash_() == '#/')

        # 2 · buscador de la lista
        p.fill('.cl-search input', 'open')
        p.wait_for_timeout(350)
        ok('lista con búsqueda: «atrás» la borra', atras() is True)
        ok('búsqueda vacía', p.input_value('.cl-search input') == '')
        ok('y sigue en la lista', hash_() == '#/')

        # 3 · dentro de un chat
        p.click('.row')
        p.wait_for_selector('.chat-head')
        ok('chat abierto', hash_().startswith('#/c/'), hash_())
        ok('chat: «atrás» vuelve a la lista', atras() is True)
        p.wait_for_timeout(300)
        ok('está en la lista', hash_() == '#/', hash_())
        ok('y la lista se ve', p.locator('.chatlist .row').first.is_visible())

        # 4 · «Nuevo chat»
        p.goto(URL + '#/nuevo'); p.wait_for_selector('.newchat')
        ok('nuevo chat: «atrás» vuelve a la lista', atras() is True)
        p.wait_for_timeout(300)
        ok('está en la lista', hash_() == '#/', hash_())

        # 5 · hoja (selector de modelo) dentro del chat
        p.goto(URL + '#/c/demo-op'); p.wait_for_selector('.chat-head')
        p.click('.chat-head-mid'); p.wait_for_selector('.sheet-layer.is-visible')
        ok('selector de modelo abierto', hojas() == 1)
        ok('hoja: «atrás» la cierra', atras() is True)
        p.wait_for_timeout(400)
        ok('hoja cerrada', hojas() == 0)
        ok('y sigue dentro del chat', hash_() == '#/c/demo-op', hash_())
        ok('otro «atrás» ya vuelve a la lista', atras() is True)
        p.wait_for_timeout(300)
        ok('está en la lista', hash_() == '#/', hash_())

        # 6 · menú ⋮ → Renombrar (una hoja abre otra)
        p.goto(URL + '#/c/demo-op'); p.wait_for_selector('.chat-head')
        p.click('.chat-head .icon-btn:last-child'); p.wait_for_selector('.sheet-layer.is-visible')
        p.get_by_text('Renombrar').first.click(); p.wait_for_timeout(450)
        ok('«Renombrar» abierto', p.locator('.sheet .rename').count() == 1)
        ok('«atrás» cierra el renombrar', atras() is True)
        p.wait_for_timeout(400)
        ok('no queda ninguna hoja', hojas() == 0)
        ok('y sigue dentro del chat', hash_() == '#/c/demo-op', hash_())

        # 7 · visor encima de una hoja (lo último abierto se cierra primero)
        p.click('.chat-head-mid'); p.wait_for_selector('.sheet-layer.is-visible')
        p.evaluate("window.dispatchEvent(new CustomEvent('jc-visor',{detail:{k:'codigo',name:'prueba.sh',code:'echo hola'}}))")
        p.wait_for_selector('.visor')
        ok('visor abierto encima de la hoja', visor() == 1 and hojas() == 1)
        ok('«atrás» cierra el visor', atras() is True)
        p.wait_for_timeout(300)
        ok('visor cerrado y la hoja sigue', visor() == 0 and hojas() == 1)
        ok('«atrás» cierra la hoja', atras() is True)
        p.wait_for_timeout(400)
        ok('todo cerrado, dentro del chat', hojas() == 0 and hash_() == '#/c/demo-op')

        # 8 · subagentes: primero vuelve de la ficha a la lista de subagentes
        p.get_by_text('subagentes trabajando').first.click()
        p.wait_for_selector('.sheet-layer.is-visible .sa-it')
        p.locator('.sa-it').first.click(); p.wait_for_timeout(350)
        ok('ficha de un subagente abierta', p.locator('.sheet .sa-vista, .sheet-alta').count() > 0)
        ok('«atrás» vuelve a la lista de subagentes', atras() is True)
        p.wait_for_timeout(350)
        ok('se ve otra vez la lista de subagentes', p.locator('.sa-it').count() > 0 and hojas() == 1)
        ok('«atrás» cierra la hoja de subagentes', atras() is True)
        p.wait_for_timeout(400)
        ok('todo cerrado, dentro del chat', hojas() == 0 and hash_() == '#/c/demo-op')

        # 9 · el botón «atrás» del navegador hace lo mismo (sin pasar por jcAtras)
        p.click('.chat-head-mid'); p.wait_for_selector('.sheet-layer.is-visible')
        p.go_back(); p.wait_for_timeout(450)
        ok('atrás del navegador: cierra la hoja', hojas() == 0)
        ok('y sigue dentro del chat', hash_() == '#/c/demo-op', hash_())
        p.go_back(); p.wait_for_timeout(450)
        ok('atrás del navegador otra vez: a la lista', hash_() == '#/', hash_())

        # 9b · dos capas y el atrás del navegador (ficha de subagente dentro de su hoja)
        p.goto(URL + '#/c/demo-op'); p.wait_for_selector('.chat-head')
        p.get_by_text('subagentes trabajando').first.click()
        p.wait_for_selector('.sheet-layer.is-visible .sa-it')
        p.locator('.sa-it').first.click(); p.wait_for_timeout(350)
        p.go_back(); p.wait_for_timeout(450)
        ok('atrás del navegador: vuelve a la lista de subagentes', p.locator('.sa-it').count() > 0 and hojas() == 1)
        p.go_back(); p.wait_for_timeout(450)
        ok('atrás del navegador: cierra la hoja', hojas() == 0 and hash_() == '#/c/demo-op')
        p.go_back(); p.wait_for_timeout(450)
        ok('atrás del navegador: a la lista', hash_() == '#/', hash_())

        # 10 · el historial no se llena de entradas sueltas: abrir y cerrar hojas y seguir pudiendo volver
        p.goto(URL + '#/c/demo-op'); p.wait_for_selector('.chat-head')
        for _ in range(3):
            p.click('.chat-head-mid'); p.wait_for_selector('.sheet-layer.is-visible')
            p.click('.sheet-backdrop'); p.wait_for_timeout(350)
        ok('tras abrir y cerrar hojas, sigue en el chat', hojas() == 0 and hash_() == '#/c/demo-op')
        ok('«atrás» vuelve a la lista a la primera', atras() is True)
        p.wait_for_timeout(300)
        ok('está en la lista', hash_() == '#/', hash_())
        ok('y en la lista «atrás» ya es segundo plano', atras() is False)

        b.close()
    print()
    print('TODO BIEN' if not fallos else f'{len(fallos)} FALLOS: ' + ', '.join(fallos))
    sys.exit(1 if fallos else 0)

run()

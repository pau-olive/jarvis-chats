import importlib.util, os, tempfile, time, shutil, json
spec = importlib.util.spec_from_file_location('cs', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'conv-sync.py')); cs = importlib.util.module_from_spec(spec); spec.loader.exec_module(cs)
T = tempfile.mkdtemp(prefix='csold-'); srv, hub = T + '/s/proj', T + '/hub/proj'; os.makedirs(srv); os.makedirs(hub)
old = time.time() - 30 * 86400
def w(base, name, txt, age):
    p = os.path.join(base, name); open(p, 'w').write(txt); os.utime(p, (age, age))
w(srv, 'vieja.jsonl', 'a\nb\n', old); w(hub, 'vieja.jsonl', 'a\nb\n', old)
w(hub, 'solo-hub-vieja.jsonl', 'x\n', old)               # solo en el hub y antigua: NO debe copiarse al servidor
w(hub, 'solo-hub-nueva.jsonl', 'y\n', time.time() - 3600) # solo en el hub y reciente: SÍ
open(os.path.join(srv, 'vieja.jsonl'), 'a').write('{"type":"custom-title","customTitle":"[Trabajo] x"}\n'); os.utime(os.path.join(srv, 'vieja.jsonl'), (time.time() - 3600,) * 2)   # el servidor añade una línea (etiqueta)
A = cs.Local(srv, T + '/s'); B = cs.Local(hub, None, is_hub=True); sp = T + '/e.json'
cs.sync(A, B, 'servidor', 'hub', sp, days=7, only_existing_to_B=True, comunes_siempre=True)
ok = 'Trabajo' in open(hub + '/vieja.jsonl').read(); print(('OK   ' if ok else 'FALLO'), 'la línea de etiqueta de una conversación VIEJA llega al hub')
ok2 = not os.path.exists(srv + '/solo-hub-vieja.jsonl'); print(('OK   ' if ok2 else 'FALLO'), 'una conversación vieja que solo está en el hub NO se copia al servidor')
ok3 = os.path.exists(srv + '/solo-hub-nueva.jsonl'); print(('OK   ' if ok3 else 'FALLO'), 'una reciente que solo está en el hub SÍ se copia')
shutil.rmtree(T); print('RESULTADO:', 'TODO OK' if ok and ok2 and ok3 else 'HAY FALLOS')

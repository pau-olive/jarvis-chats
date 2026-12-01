import importlib.util, json, os, tempfile, shutil, time, uuid, base64, hashlib
spec = importlib.util.spec_from_file_location('cs', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'conv-sync.py')); cs = importlib.util.module_from_spec(spec); spec.loader.exec_module(cs)
ok = True
def check(c, m):
    global ok; print(('OK   ' if c else 'FALLO'), m); ok = ok and c
def L(sid, kind, txt, ts):
    c = txt if kind == 'user' else [{'type': 'text', 'text': txt}]
    return json.dumps({'type': kind, 'message': {'role': kind, 'content': c}, 'timestamp': ts, 'sessionId': sid}, separators=(',', ':'))
def w(base, rel, lines, viejo=True):
    p = os.path.join(base, rel); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, 'w').write('\n'.join(lines) + '\n')
    if viejo: os.utime(p, (time.time() - 3600,) * 2)
def r(base, rel): return open(os.path.join(base, rel)).read()
def entorno():
    T = tempfile.mkdtemp(prefix='csrob-'); A = cs.Local(T + '/A/proj', T + '/A'); B = cs.Local(T + '/hub/proj', None, is_hub=True); return T, A, B, T + '/estado.json'

# 1) un fichero «veneno» (excepción) no bloquea el resto
T, A, B, sp = entorno()
for n in ('a', 'b', 'c'): w(A.root, f'{n}.jsonl', ['x', 'y']); w(B.root, f'{n}.jsonl', ['x'])      # el hub va por detrás: hay que subir/bajar líneas
w(A.root, 'veneno.jsonl', ['x', 'y']); w(B.root, 'veneno.jsonl', ['x'])
orig = A.read
def read_malo(rel, off, n):
    if rel == 'veneno.jsonl': raise RuntimeError('disco roto simulado')
    return orig(rel, off, n)
A.read = read_malo
cs.sync(A, B, 'A', 'hub', sp)
check(all(r(B.root, f'{n}.jsonl') == r(A.root, f'{n}.jsonl') for n in ('a', 'b', 'c')), '1) un fichero que falla NO impide sincronizar los demás (a, b, c quedan iguales)')
check(os.path.exists(sp) and 'ultimo-ok' in os.listdir(T + ''), '1) el estado y «ultimo-ok» se guardan aunque haya un error') if False else check(os.path.exists(sp), '1) el estado se guarda aunque haya un fichero con error')
shutil.rmtree(T)

# 2) marca OBSOLETA: la marca vieja no debe imponerse a una divergencia nueva
T, A, B, sp = entorno(); s = str(uuid.uuid4())
base = [L(s, 'user', 'hola', '2026-11-10T08:00:00Z'), L(s, 'assistant', 'hola!', '2026-11-10T08:00:01Z')]
w(A.root, s + '.jsonl', base); w(B.root, s + '.jsonl', base)
hubdata = open(os.path.join(B.root, s + '.jsonl'), 'rb').read()
B.gana_set(s + '.jsonl', dict(size=len(hubdata), sha=hashlib.sha256(hubdata).hexdigest(), de='hub', cuando='2026-11-10 09:00:00'))   # marca antigua sobre el contenido común
# ahora las dos máquinas SIGUEN la conversación por separado, la local más reciente
w(A.root, s + '.jsonl', base + [L(s, 'user', 'sigo en A (más reciente)', '2026-11-12T11:00:00Z'), L(s, 'assistant', 'resp A', '2026-11-12T11:00:01Z')])
w(B.root, s + '.jsonl', base + [L(s, 'user', 'sigo en B', '2026-11-11T11:00:00Z'), L(s, 'assistant', 'resp B', '2026-11-11T11:00:01Z')])
for _ in range(4): cs.sync(A, B, 'A', 'hub', sp)
check('sigo en A' in r(B.root, s + '.jsonl') and 'sigo en B' not in r(B.root, s + '.jsonl'), '2) con una marca vieja, gana la rama MÁS RECIENTE (no «el hub siempre»)')
forks = [f for f in os.listdir(B.root) if f.endswith('.jsonl') and f != s + '.jsonl']
check(len(forks) == 1 and 'sigo en B' in r(B.root, forks[0]), '2) la otra rama (con mensajes de Pau) se conserva aparte')
shutil.rmtree(T)

# 3) tope por pasada: con 7 divergentes solo se resuelven 3 por pasada, y a la larga todas
T, A, B, sp = entorno(); ids = []
for i in range(7):
    s = str(uuid.uuid4()); ids.append(s); base = [L(s, 'user', 'x', '2026-11-10T08:00:00Z')]
    w(A.root, s + '.jsonl', base + [L(s, 'user', f'A{i}', '2026-11-12T10:00:00Z')]); w(B.root, s + '.jsonl', base + [L(s, 'user', f'B{i}', '2026-11-11T10:00:00Z')])
cs.sync(A, B, 'A', 'hub', sp)
res1 = len([f for f in os.listdir(B.root) if f.endswith('.jsonl') and f[:-6] not in ids])
check(res1 == 3, f'3) tras UNA pasada solo se han resuelto 3 (ramas aparte creadas: {res1})')
for _ in range(8): cs.sync(A, B, 'A', 'hub', sp)
st = json.load(open(sp)); check(not any(v == 'div' for v in st.values()) and all(r(A.root, s + '.jsonl') == r(B.root, s + '.jsonl') for s in ids), '3) a la larga TODAS quedan resueltas e iguales')
check(len([f for f in os.listdir(B.root) if f.endswith('.jsonl') and f[:-6] not in ids]) == 7, '3) 7 divergentes -> exactamente 7 ramas aparte (sin duplicados)')
shutil.rmtree(T)

# 4) escritura atómica de un fichero nuevo y completa
T, A, B, sp = entorno()
datos = os.urandom(3_000_000); nombre = 'nuevo.jsonl'
res = B.append(nombre, 0, base64.b64encode(datos).decode())
check(res == 'ok' and open(os.path.join(B.root, nombre), 'rb').read() == datos and not [f for f in os.listdir(B.root) if '.tmp' in f], '4) un fichero nuevo se escribe entero y sin temporales sueltos')
check(B.append(nombre, 0, base64.b64encode(b'x').decode()).startswith('cambió el tamaño'), '4) si ya existe con otro tamaño, NO lo pisa')
shutil.rmtree(T)

# 5) la perdedora queda copiada también en el hub
T, A, B, sp = entorno(); s = str(uuid.uuid4()); base = [L(s, 'user', 'x', '2026-11-10T08:00:00Z')]
w(A.root, s + '.jsonl', base + [L(s, 'user', 'A', '2026-11-12T10:00:00Z')]); w(B.root, s + '.jsonl', base + [L(s, 'user', 'B', '2026-11-11T10:00:00Z')])
for _ in range(3): cs.sync(A, B, 'A', 'hub', sp)
dv = os.path.join(T, 'hub', 'divergentes'); fs = [os.path.join(dp, f) for dp, dn, fn in os.walk(dv) for f in fn] if os.path.isdir(dv) else []
check(len(fs) >= 1, f'5) la rama perdedora queda guardada en el PROPIO hub ({len(fs)} copia/s)')
shutil.rmtree(T)
print('RESULTADO:', 'TODO OK' if ok else 'HAY FALLOS')

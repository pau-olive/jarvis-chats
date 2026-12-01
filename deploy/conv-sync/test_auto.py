import importlib.util, json, os, tempfile, shutil, time, uuid, base64
spec = importlib.util.spec_from_file_location('cs', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'conv-sync.py')); cs = importlib.util.module_from_spec(spec); spec.loader.exec_module(cs)
T = tempfile.mkdtemp(prefix='cstest-'); rootA, home, hub = T + '/A/proj', T + '/A', T + '/hub/proj'
os.makedirs(rootA); os.makedirs(hub)
def L(sid, kind, txt, ts):
    if kind == 'user': return json.dumps({'type': 'user', 'message': {'role': 'user', 'content': txt}, 'timestamp': ts, 'sessionId': sid}, separators=(',', ':'))
    return json.dumps({'type': 'assistant', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': txt}]}, 'timestamp': ts, 'sessionId': sid}, separators=(',', ':'))
def w(base, rel, lines):
    p = os.path.join(base, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
    open(p, 'w').write('\n'.join(lines) + '\n'); os.utime(p, (time.time() - 3600, time.time() - 3600))
def r(base, rel): return open(os.path.join(base, rel)).read()
ok = True
def check(c, m):
    global ok; print(('OK   ' if c else 'FALLO'), m); ok = ok and c
# S1: dos ramas con mensajes de Pau (A más reciente)
s1 = str(uuid.uuid4()); base = [L(s1, 'user', 'hola', '2026-11-12T08:00:00Z'), L(s1, 'assistant', 'hola!', '2026-11-12T08:00:01Z')]
w(rootA, s1 + '.jsonl', base + [L(s1, 'user', 'rama A mensaje', '2026-11-12T10:00:00Z'), L(s1, 'assistant', 'resp A', '2026-11-12T10:00:01Z')])
w(hub, s1 + '.jsonl', base + [L(s1, 'user', 'rama B mensaje', '2026-11-12T09:00:00Z'), L(s1, 'assistant', 'resp B', '2026-11-12T09:00:01Z')])
# S2: solo A tiene mensaje de Pau, el hub solo asistente
s2 = str(uuid.uuid4()); base2 = [L(s2, 'user', 'x', '2026-11-12T08:00:00Z')]
w(rootA, s2 + '.jsonl', base2 + [L(s2, 'user', 'solo A', '2026-11-12T10:00:00Z')]); w(hub, s2 + '.jsonl', base2 + [L(s2, 'assistant', 'solo hub asistente', '2026-11-12T11:00:00Z')])
# S3: solo el hub tiene mensaje de Pau
s3 = str(uuid.uuid4()); base3 = [L(s3, 'user', 'x', '2026-11-12T08:00:00Z')]
w(rootA, s3 + '.jsonl', base3 + [L(s3, 'assistant', 'A asistente', '2026-11-12T10:00:00Z')]); w(hub, s3 + '.jsonl', base3 + [L(s3, 'user', 'solo hub', '2026-11-12T09:00:00Z')])
# S4: log de subagente, gana el de más contenido (hub)
s4 = str(uuid.uuid4()); rel4 = s4 + '/subagents/agent-x.jsonl'; b4 = [L(s4, 'assistant', 'c', '2026-11-12T08:00:00Z')]
w(rootA, rel4, b4 + [L(s4, 'assistant', 'a1', '2026-11-12T10:00:00Z')]); w(hub, rel4, b4 + [L(s4, 'assistant', 'b1', '2026-11-12T09:00:00Z'), L(s4, 'assistant', 'b2', '2026-11-12T09:00:01Z'), L(s4, 'assistant', 'b3', '2026-11-12T09:00:02Z')])
A = cs.Local(rootA, home); B = cs.Local(hub, None, is_hub=True); sp = T + '/estado.json'
for n in (1, 2, 3):
    print('--- pasada', n); cs.sync(A, B, 'A', 'hub', sp)
check(r(rootA, s1 + '.jsonl') == r(hub, s1 + '.jsonl') and 'rama A mensaje' in r(hub, s1 + '.jsonl') and 'rama B mensaje' not in r(hub, s1 + '.jsonl'), 'S1: gana la rama más reciente (A) y A == hub')
forks = [f for f in os.listdir(hub) if f.endswith('.jsonl') and f[:-6] not in (s1, s2, s3)]
f1 = [f for f in forks if 'rama B mensaje' in r(hub, f)]
check(len(f1) == 1 and 'Rama paralela' in r(hub, f1[0]) and s1 not in r(hub, f1[0]), f'S1: la rama B se conserva como conversación aparte ({f1})')
check(f1 and f1[0] in os.listdir(rootA), 'S1: la copia aparte llega también a A')
check('solo A' in r(hub, s2 + '.jsonl') and r(rootA, s2 + '.jsonl') == r(hub, s2 + '.jsonl'), 'S2: gana A (tiene mensajes de Pau)')
check('solo hub' in r(rootA, s3 + '.jsonl') and r(rootA, s3 + '.jsonl') == r(hub, s3 + '.jsonl'), 'S3: gana el hub y A lo adopta')
check(not any('solo A' in r(hub, f) or 'solo hub asistente' in r(hub, f) for f in forks), 'S2/S3: las ramas sin mensajes de Pau NO crean conversaciones aparte')
check(r(rootA, rel4) == r(hub, rel4) and 'b3' in r(rootA, rel4), 'S4: subagente, gana el de más contenido')
bk = []
for dp, dn, fn in os.walk(home + '/conv-divergentes'): bk += fn
check(len(bk) >= 3, f'las copias perdedoras quedan guardadas en conv-divergentes ({len(bk)} ficheros)')
st = json.load(open(sp)); check(not any(v == 'div' for v in st.values()), 'no queda NINGUNA marcada como divergente')
check(len(forks) == 1, f'solo se creó 1 conversación aparte en total ({len(forks)})')
shutil.rmtree(T); print('RESULTADO:', 'TODO OK' if ok else 'HAY FALLOS')

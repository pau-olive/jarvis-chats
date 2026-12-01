#!/usr/bin/env python3
"""conv-sync: sincroniza las CONVERSACIONES de Claude (.jsonl) por AÑADIDO (append), nunca reemplazando.

Único mecanismo para los .jsonl de projects/ (Syncthing los ignora). Almacén central (hub) en el servidor:
  $CONV_SYNC_HUB   (fichero a fichero, mismo nombre relativo)
Clientes:
  - WSL de cada PC:      conv-sync.py            (~/.claude/projects/<proyecto de ~> <-> hub por ssh a $CONV_SYNC_SSH)
  - Claude del servidor: conv-sync.py --servidor (~/.claude/projects/<proyecto de ~> <-> hub, local)
Configuración por variables de entorno:
  CONV_SYNC_HUB   carpeta del hub en el servidor (por defecto ~/sync-hub/conversaciones)
  CONV_SYNC_SSH   destino ssh del servidor, p. ej. "usuario@servidor" (con clave; solo en los clientes)
  CONV_SYNC_PORT  puerto ssh (por defecto 22)
  JC_PUBLIC_URL   URL de Jarvis Chats para apuntar desde qué dispositivo se usó cada conversación (opcional;
                  token en ~/.config/jarvis-chats/token)

Reglas (29/9/2026, tras romperse la conversación del rediseño con rsync --update):
  * Solo se ESCRIBE en un destino si su contenido es PREFIJO exacto del origen: se añaden las líneas que faltan.
  * Solo se copian líneas completas (hasta el último \n), por si el origen se está escribiendo.
  * Nunca se escribe en un .jsonl de un lado donde esa sesión esté ABIERTA (sessions/*.json con pid vivo o
    el id en la línea de comandos de un proceso claude) ni modificado hace < 10 min. El hub no es "de nadie".
  * Si los dos lados divergen (ninguno es prefijo del otro) no se toca nada: se guarda copia del otro lado en
    ~/.claude/conv-divergentes/ y se avisa en el log.
  * Los borrados no se propagan.
  * 2/11/2026 `conv-sync.py --gana <sessionId>`: resuelve una DIVERGENTE. La copia de ESTA máquina pasa a ser la
    buena: sube al hub (la del hub se guarda antes en conv-divergentes/) y deja una marca en el hub. Cada otra
    máquina con una rama distinta la guarda en conv-divergentes/ y la sustituye por la del hub, SOLO si allí la
    sesión está cerrada (si está abierta, espera y lo hace en la siguiente pasada).
"""
import os, sys, json, hashlib, base64, time, subprocess, fcntl, socket, re

MIN_AGE=60
HUB_RAW = os.environ.get('CONV_SYNC_HUB', '~/sync-hub/conversaciones')
HUB = os.path.expanduser(HUB_RAW)
SSH = ['ssh', '-p', os.environ.get('CONV_SYNC_PORT', '22'), '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=15',
       '-o', 'ServerAliveInterval=30', os.environ.get('CONV_SYNC_SSH', '')]
# proyecto de Claude Code de la carpeta personal (Claude codifica la ruta cambiando cada carácter no alfanumérico por «-»)
PROYECTO_HOME = re.sub(r'[^a-zA-Z0-9]', '-', os.path.expanduser('~'))
HOST = socket.gethostname()

def log(*a):
    print(time.strftime('%F %T'), *a, flush=True)

# ---------------------------------------------------------------- dispositivo (Jarvis Chats)
# Las líneas que ESTA máquina sube al hub las ha escrito ella: se apunta en Jarvis Chats como último dispositivo de esa
# conversación, con la hora de la última línea (gana siempre el uso más reciente; el mod jarvis-grupo lo apunta al momento).
# nombre bonito de cada máquina (hostname -> nombre); opcional: CONV_SYNC_NOMBRES='{"MI-PC": "PC principal"}'
NOMBRES = json.loads(os.environ.get('CONV_SYNC_NOMBRES', '{}'))
MARCAS = []

def marca_dispositivo(rel, chunk_b64):
    try:
        data = base64.b64decode(chunk_b64)
        lines = [l for l in data.split(b'\n') if l.strip()]
        for l in reversed(lines):
            m = re.search(rb'"timestamp":"([^"]+)"', l)
            if not m:
                continue
            ep = re.search(rb'"entrypoint":"([^"]+)"', l)
            if ep and ep.group(1) != b'cli':
                return          # claude -p (la app u otros scripts): no es alguien en una terminal
            from datetime import datetime
            at = int(datetime.fromisoformat(m.group(1).decode().replace('Z', '+00:00')).timestamp() * 1000)
            sid = os.path.basename(rel)[:-6]
            MARCAS.append({'sid': sid, 'device': NOMBRES.get(HOST, HOST), 'at': at})
            return
    except Exception as e:
        log('marca dispositivo', rel, e)

def huellas_locales(sdir):
    """Cada 6 h: conversaciones que se han usado en ESTA máquina según lo que no viaja por Syncthing
    (~/.claude/sessions/*.json de terminales y ~/.claude/session-env/<id>/), con la hora del uso."""
    marca = os.path.join(sdir, 'huellas-enviadas')
    try:
        if time.time() - os.path.getmtime(marca) < 6 * 3600:
            return
    except OSError:
        pass
    import glob
    home = os.path.expanduser('~/.claude'); vistos = {}
    for f in glob.glob(home + '/sessions/*.json'):
        try:
            j = json.load(open(f))
        except Exception:
            continue
        if j.get('kind', 'interactive') != 'interactive' or j.get('entrypoint', 'cli') != 'cli':
            continue
        sid, at = j.get('sessionId'), int(j.get('updatedAt') or j.get('startedAt') or 0)
        if sid and at > vistos.get(sid, 0):
            vistos[sid] = at
    for d in glob.glob(home + '/session-env/*'):
        sid, at = os.path.basename(d), int(os.path.getmtime(d) * 1000)
        if at > vistos.get(sid, 0):
            vistos[sid] = at
    for sid, at in vistos.items():
        MARCAS.append({'sid': sid, 'device': NOMBRES.get(HOST, HOST), 'at': at})
    open(marca, 'w').write(time.strftime('%F %T'))

def enviar_marcas():
    if not MARCAS:
        return
    try:
        import urllib.request
        tok = open(os.path.expanduser('~/.config/jarvis-chats/token')).read().strip()
        base = os.environ.get('JC_PUBLIC_URL', '').rstrip('/')
        if not base:
            return
        req = urllib.request.Request(base + '/api/devices', method='POST',
                                     data=json.dumps({'items': MARCAS}).encode(),
                                     headers={'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json'})
        urllib.request.urlopen(req, timeout=20).read()
    except Exception as e:
        log('no se pudo apuntar el dispositivo en Jarvis Chats:', e)

# ---------------------------------------------------------------- endpoint local
class Local:
    def __init__(self, root, claude_home, is_hub=False):
        self.root, self.home, self.is_hub = root, claude_home, is_hub
        os.makedirs(root, exist_ok=True)
        self._busy = None

    def manifest(self, days=None):
        out, lim = {}, (time.time() - days * 86400) if days else 0
        for dp, dn, fn in os.walk(self.root):
            for f in fn:
                if not f.endswith('.jsonl') or 'sync-conflict' in f:
                    continue
                p = os.path.join(dp, f)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                if st.st_mtime < lim:
                    continue
                out[os.path.relpath(p, self.root)] = [st.st_size, st.st_mtime]
        return out

    def prefix_hash(self, rel, n):
        h = hashlib.sha256()
        with open(os.path.join(self.root, rel), 'rb') as f:
            left = n
            while left > 0:
                b = f.read(min(1 << 20, left))
                if not b:
                    break
                h.update(b); left -= len(b)
        return h.hexdigest()

    def read(self, rel, off, n):
        with open(os.path.join(self.root, rel), 'rb') as f:
            f.seek(off); b = f.read(n)
            while b'\n' not in b and len(b) == n:   # línea más larga que el trozo: leer hasta su final
                more = f.read(1 << 20)
                if not more:
                    break
                b += more; n += len(more)
        i = b.rfind(b'\n')                     # solo líneas completas
        return base64.b64encode(b[:i + 1] if i >= 0 else b'').decode()

    def busy_ids(self):
        if self._busy is None:
            ids = set()
            sd = os.path.join(self.home, 'sessions')
            for f in (os.listdir(sd) if os.path.isdir(sd) else []):
                try:
                    j = json.load(open(os.path.join(sd, f)))
                    cmd = open('/proc/%d/cmdline' % int(j['pid']), 'rb').read()
                    if b'claude' in cmd:          # pid vivo Y de claude (evita pids reciclados / sesiones de un clon)
                        ids.add(j.get('sessionId'))
                except Exception:
                    pass
            try:
                ps = subprocess.run(['ps', '-eo', 'args'], capture_output=True, text=True).stdout
                for line in ps.splitlines():
                    if 'claude' in line:
                        ids.update(re.findall(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', line))
            except Exception:
                pass
            self._busy = ids
        return self._busy

    def is_hub_side(self):
        return self.is_hub

    def busy(self, rel):
        if self.is_hub:
            return False
        p = os.path.join(self.root, rel)
        if os.path.exists(p) and time.time() - os.stat(p).st_mtime < MIN_AGE:
            return 'modificado hace <10 min'
        sid = rel.split('/')[0].replace('.jsonl', '')
        if sid in self.busy_ids():
            return 'sesión abierta'
        return False

    def append(self, rel, expected, data_b64):
        p = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        cur = os.path.getsize(p) if os.path.exists(p) else 0
        if cur != expected:
            return 'cambió el tamaño (%d != %d), otra vez será' % (cur, expected)
        data = base64.b64decode(data_b64)
        if expected == 0 and not os.path.exists(p):      # fichero NUEVO: atómico (tmp + rename), nunca queda a medias aunque se llene el disco
            tmp = p + '.tmp-%d' % os.getpid()
            try:
                with open(tmp, 'wb') as f:
                    f.write(data); f.flush(); os.fsync(f.fileno())
                os.chmod(tmp, 0o600); os.replace(tmp, p)
            finally:
                if os.path.exists(tmp):
                    os.unlink(tmp)
            return 'ok'
        fd = os.open(p, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        try:
            v = memoryview(data)
            while len(v):                                 # os.write puede escribir menos de lo pedido
                n = os.write(fd, v); v = v[n:]
            os.fsync(fd)
        finally:
            os.close(fd)
        return 'ok'

    def save_divergent(self, rel, data_b64):
        d = os.path.join(self.home, 'conv-divergentes', time.strftime('%Y%m%d-%H%M%S'))
        p = os.path.join(d, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, 'wb') as f:
            f.write(base64.b64decode(data_b64))
        return p

    def read_all(self, rel):
        return base64.b64encode(open(os.path.join(self.root, rel), 'rb').read()).decode()

    def replace(self, rel, data_b64):
        """Sustituye el fichero entero (atómico). Solo para resolver divergentes (--gana)."""
        p = os.path.join(self.root, rel); os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + '.gana-tmp'
        with open(tmp, 'wb') as f:
            f.write(base64.b64decode(data_b64))
        os.chmod(tmp, 0o600); os.replace(tmp, p)
        return 'ok'

    def _marca(self, rel):
        return os.path.join(os.path.dirname(self.root), '.gana-conv', rel + '.json')

    def gana_get(self, rel):
        try:
            return json.load(open(self._marca(rel)))
        except Exception:
            return None

    def gana_set(self, rel, marca):
        p = self._marca(rel); os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp = p + '.tmp-%d' % os.getpid()
        with open(tmp, 'w') as f:
            json.dump(marca, f); f.flush(); os.fsync(f.fileno())
        os.replace(tmp, p); return 'ok'

    def guardar_copia(self, rel, data_b64):
        """Copia de seguridad de una rama PERDEDORA en el propio hub (así no depende de que sobreviva el conv-divergentes/ de una máquina)."""
        p = os.path.join(os.path.dirname(self.root), 'divergentes', time.strftime('%Y%m%d-%H%M%S'), rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, 'wb') as f:
            f.write(base64.b64decode(data_b64)); f.flush(); os.fsync(f.fileno())
        return p

# ---------------------------------------------------------------- endpoint remoto (RPC por ssh)
class Remote:
    def __init__(self):
        me = open(os.path.abspath(__file__), 'rb').read()
        cmd = ('mkdir -p %s && cat > ~/bin/conv-sync.py.new.$$ && mv ~/bin/conv-sync.py.new.$$ ~/bin/conv-sync.py && '
               'chmod +x ~/bin/conv-sync.py' % HUB_RAW)
        subprocess.run(SSH + [cmd], input=me, check=True)
        self.p = subprocess.Popen(SSH + ["exec env CONV_SYNC_HUB='%s' python3 ~/bin/conv-sync.py --serve-hub" % HUB_RAW], stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, text=True, bufsize=1)
        r = self._rd()
        if r != 'LOCK':
            raise SystemExit('hub ocupado o sin respuesta: %r' % r)

    def _rd(self):
        l = self.p.stdout.readline()
        if not l:
            raise SystemExit('conexión con el hub perdida')
        return json.loads(l)

    def call(self, m, *a):
        self.p.stdin.write(json.dumps([m, a]) + '\n')
        r = self._rd()
        if isinstance(r, dict) and 'err' in r:
            raise RuntimeError(r['err'])
        return r

    def __getattr__(self, m):
        return lambda *a: self.call(m, *a)

    def is_hub_side(self):
        return True

    def close(self):
        try:
            self.p.stdin.close(); self.p.wait(10)
        except Exception:
            pass

def serve_hub():
    os.makedirs(HUB, exist_ok=True)
    lk = open(os.path.join(os.path.dirname(HUB), '.conv-sync.lock'), 'w')
    for _ in range(120):
        try:
            fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB); break
        except OSError:
            time.sleep(1)
    else:
        print(json.dumps('BUSY'), flush=True); return
    print(json.dumps('LOCK'), flush=True)
    ep = Local(HUB, None, is_hub=True)
    import select
    while True:
        lista, _, _ = select.select([sys.stdin], [], [], 300)
        if not lista:
            break                      # cliente mudo 5 min (portátil suspendido, red caída): se suelta el bloqueo del hub
        line = sys.stdin.readline()
        if not line:
            break
        m, a = json.loads(line)
        try:
            r = getattr(ep, m)(*a)
        except Exception as e:
            r = {'err': repr(e)}
        print(json.dumps(r), flush=True)

# ---------------------------------------------------------------- lógica

# ---------------------------------------------------------------- resolución AUTOMÁTICA de divergentes (12/11/2026)
# Pau: «no ha de haber nunca ni una divergente». Dos ramas de la misma conversación (se siguió en dos máquinas a la vez):
#   * gana la rama con mensajes de Pau; si las dos tienen, la más reciente; si ninguna (logs de subagentes), la de más contenido;
#   * si la rama PERDEDORA tiene mensajes de Pau, se conserva ENTERA como conversación aparte («↳ Rama paralela · título»,
#     id determinista, así que varias máquinas llegan al mismo fichero y no se duplica);
#   * la copia perdedora siempre se guarda además en conv-divergentes/. Nunca se pierde nada.
import uuid

_IGNORAR = ('<system-reminder', '<task-notification', 'This session is being continued', '[Request interrupted', '<local-command', 'Caveat:')

def _usuario(lines):
    """¿hay algún mensaje escrito por Pau? (no resultados de herramientas, no avisos del sistema; SÍ pegados con <...> e imágenes sueltas)"""
    for l in lines:
        if not l.startswith(b'{') or b'"type":"user"' not in l or b'"isSidechain":true' in l or b'"isMeta":true' in l:
            continue
        try:
            d = json.loads(l)
        except Exception:
            continue
        c = d.get('message', {}).get('content')
        if isinstance(c, str):
            t = c.strip()
        else:
            bl = [x for x in (c or []) if isinstance(x, dict)]
            if bl and all(x.get('type') == 'tool_result' for x in bl):
                continue
            t = ' '.join(x.get('text', '') for x in bl if x.get('type') == 'text').strip()
            if not t and any(x.get('type') == 'image' for x in bl):
                return True
        if t and not t.startswith(_IGNORAR):
            return True
    return False

def _ts(s):
    from datetime import datetime
    try:
        return datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()
    except Exception:
        return 0.0

def _ultima(lines):
    for l in reversed(lines):
        m = re.search(rb'"timestamp":"([^"]+)"', l)
        if m:
            return m.group(1).decode()
    return ''

def _titulo(lines):
    t = None
    for l in lines:
        if l.startswith(b'{"type":"custom-title"') or l.startswith(b'{"type":"ai-title"'):
            try:
                j = json.loads(l); t = j.get('customTitle') or j.get('aiTitle') or t
            except Exception:
                pass
    return t or 'Conversación'

def _ramas(A, B, rel):
    a = base64.b64decode(A.read_all(rel)); a = a[:a.rfind(b'\n') + 1]
    b = base64.b64decode(B.read_all(rel)); b = b[:b.rfind(b'\n') + 1]
    la, lb = a.split(b'\n')[:-1], b.split(b'\n')[:-1]
    k = 0
    while k < min(len(la), len(lb)) and la[k] == lb[k]:
        k += 1
    return a, b, la, lb, k

def preservar_rama(B, rel, la, k, perdedora):
    """Si la rama perdedora trae mensajes de Pau, la guarda entera como conversación aparte (solo sesiones, no subagentes)."""
    if '/' in rel or not perdedora or not _usuario(perdedora):
        return None
    sid = rel[:-6]
    nuevo = str(uuid.uuid5(uuid.NAMESPACE_URL, 'conv-fork:%s:%s' % (sid, hashlib.sha256(b'\n'.join(perdedora)).hexdigest()[:16])))
    cuerpo = (b'\n'.join(la[:k] + perdedora) + b'\n').replace(sid.encode(), nuevo.encode())
    cuerpo += json.dumps({'type': 'custom-title', 'customTitle': '\u21b3 Rama paralela \u00b7 ' + _titulo(la[:k] + perdedora), 'sessionId': nuevo},
                         ensure_ascii=False).encode() + b'\n'
    r = B.append(nuevo + '.jsonl', 0, base64.b64encode(cuerpo).decode())
    if r == 'ok':
        log('RAMA PARALELA conservada como conversación aparte:', nuevo + '.jsonl', '(de %s, %d KB)' % (rel, len(cuerpo) // 1024))
    return nuevo

def autoresolver(A, B, rel, state_path):
    """Devuelve 'A'/'B' (ganadora), 'ocupada' (aquí la sesión está abierta: se espera, sin crear nada) o None."""
    a, b, la, lb, k = _ramas(A, B, rel)
    ta, tb = la[k:], lb[k:]
    ua, ub = ('/' not in rel and _usuario(ta)), ('/' not in rel and _usuario(tb))
    if ua and not ub:
        gan = 'A'
    elif ub and not ua:
        gan = 'B'
    elif ua and ub:
        gan = 'A' if _ts(_ultima(ta)) > _ts(_ultima(tb)) else 'B'     # por fecha real (no por texto), la más reciente
    else:
        gan = 'A' if sum(map(len, ta)) > sum(map(len, tb)) else 'B'
    if gan == 'B' and A.busy(rel):
        return 'ocupada'          # la copia de aquí perdería pero está abierta: no se crea ninguna rama aparte hasta poder sustituirla
    preservar_rama(B, rel, la, k, tb if gan == 'A' else ta)
    try:      # copia de seguridad COMPLETA de la perdedora también en el hub (no depende de un conv-divergentes/ local)
        B.guardar_copia(rel, base64.b64encode(b if gan == 'A' else a).decode())
    except Exception as e:
        log('no se pudo guardar la copia de la perdedora en el hub:', rel, repr(e)[:120])
    if gan == 'A':
        gana(A, B, rel, state_path)
    else:
        B.gana_set(rel, dict(size=len(b), sha=hashlib.sha256(b).hexdigest(), de='hub', cuando=time.strftime('%F %T')))
        log('AUTO-RESUELTA (gana el hub):', rel)
    return gan

MAX_RESOLUCIONES = 3        # por pasada: la primera vez tras un cambio no puede resolver 100 divergentes de golpe (RAM, bloqueo del hub)

def sync(A, B, nameA, nameB, state_path, days=None, only_existing_to_B=False, only_existing_to_A=False, comunes_siempre=False):
    try:
        st = json.load(open(state_path))
    except Exception:
        st = {}
    mA, mB = A.manifest(days), B.manifest(days)
    if comunes_siempre and days:
        # 12/11/2026: lo que existe en los DOS lados se sincroniza siempre, sea cual sea su edad (antes las de >7 días ni se comparaban:
        # ni llegaban las etiquetas/líneas nuevas ni se veían las divergencias). Los ficheros que solo están en uno siguen limitados por `days`.
        fa, fb = A.manifest(None), B.manifest(None)
        for r in fa:
            if r in fb:
                mA[r] = fa[r]; mB[r] = fb[r]
    stats = dict(iguales=0, a_B=0, a_A=0, ocupados=0, divergentes=0, errores=0)
    res = [0]

    def una(rel):
        sA = mA.get(rel, [0])[0] if rel in mA else 0
        sB = mB.get(rel, [0])[0] if rel in mB else 0
        if rel in mA and rel in mB and st.get(rel) == [sA, sB] and sA == sB:
            stats['iguales'] += 1; return
        n = min(sA, sB)
        try:
            same_prefix = n == 0 or A.prefix_hash(rel, n) == B.prefix_hash(rel, n)
        except Exception as e:
            log('ERROR hash', rel, e); stats['errores'] += 1; return
        if not same_prefix:
            marca = B.gana_get(rel) if B.is_hub_side() else None
            if marca and marca['size'] <= sB and B.prefix_hash(rel, marca['size']) == marca['sha']:
                _la, _k, obsoleta = [], 0, False
                try:
                    _a, _b, _la, _lb, _k = _ramas(A, B, rel)
                    # marca OBSOLETA: lo de aquí ya compartía TODO lo marcado y siguió creciendo → es una divergencia NUEVA, no la de la marca
                    obsoleta = sum(len(x) + 1 for x in _la[:_k]) >= marca['size']
                except Exception as e:
                    log('no se pudo comprobar la rama local de', rel, repr(e)[:100])
                if not obsoleta:
                    if A.busy(rel):
                        stats['ocupados'] += 1; return
                    try:      # si lo de aquí trae mensajes de Pau y no está ya conservado, se guarda como conversación aparte antes de sustituir
                        preservar_rama(B, rel, _la, _k, _la[_k:])
                    except Exception as e:
                        log('no se pudo conservar la rama local de', rel, repr(e)[:100])
                    p = A.save_divergent(rel, A.read_all(rel))
                    A._busy = None          # la sesión pudo abrirse mientras se leía: se vuelve a mirar JUSTO antes de sustituir
                    if A.busy(rel) or os.path.getsize(os.path.join(A.root, rel)) != sA:
                        stats['ocupados'] += 1; return
                    A.replace(rel, B.read_all(rel))
                    log('GANADORA aplicada (marca de %s, %s):' % (marca.get('de'), marca.get('cuando')), rel,
                        '| la rama de aquí guardada en', p)
                    st[rel] = [sB, sB]; stats['a_A'] += 1; return
            if res[0] >= MAX_RESOLUCIONES:
                stats['divergentes'] += 1; return        # ya se han resuelto las de esta pasada: el resto, en las siguientes
            gan = autoresolver(A, B, rel, state_path)
            if gan == 'ocupada':
                stats['ocupados'] += 1; return
            if gan:
                res[0] += 1; stats['resueltas'] = stats.get('resueltas', 0) + 1
                st.pop(rel, None); return                # la próxima pasada aplica la ganadora (si aquí la sesión está cerrada)
            if st.get(rel) != 'div':
                keeper, other = (A, B) if A.home else (B, A)
                if keeper.home:
                    p = keeper.save_divergent(rel, other.read_all(rel))
                    log('DIVERGENTE (no se toca):', rel, '| copia del otro lado en', p)
                st[rel] = 'div'
            stats['divergentes'] += 1; return
        if sA == sB:
            st[rel] = [sA, sB]; stats['iguales'] += 1; return
        if sA > sB:
            src, dst, off, need, tag, dname = A, B, sB, sA - sB, 'a_B', nameB
            if only_existing_to_B and rel not in mB:
                return
        else:
            src, dst, off, need, tag, dname = B, A, sA, sB - sA, 'a_A', nameA
            if only_existing_to_A and rel not in mA:
                return
        why = dst.busy(rel)
        if why:
            stats['ocupados'] += 1; return
        moved = 0
        last_chunk = None
        while moved < need:
            chunk = src.read(rel, off + moved, min(8 << 20, need - moved))
            if not chunk:
                break                       # línea a medias en el origen: la próxima vez
            r = dst.append(rel, off + moved, chunk)
            if r != 'ok':
                log('saltado', rel, r); break
            moved += len(base64.b64decode(chunk))
            last_chunk = chunk
        if moved and tag == 'a_B' and dname == 'hub' and last_chunk:
            marca_dispositivo(rel, last_chunk)
        if moved:
            stats[tag] += 1
            log('+%d bytes -> %s: %s' % (moved, dname, rel))
        nA = sA + moved if tag == 'a_A' else sA
        nB = sB + moved if tag == 'a_B' else sB
        st[rel] = [nA, nB]

    for rel in sorted(set(mA) | set(mB)):
        try:
            una(rel)
        except Exception as e:        # un fichero «veneno» NO puede parar la sincronización de todos los demás (SystemExit sí propaga: sin hub no hay nada que hacer)
            stats['errores'] += 1
            try:
                log('ERROR en', rel, repr(e)[:200])
            except Exception:
                log('ERROR en un fichero con nombre ilegible', repr(e)[:100])
    tmp = state_path + '.tmp'
    json.dump(st, open(tmp, 'w')); os.replace(tmp, state_path)
    log('resumen', nameA, '<->', nameB, stats)
    open(os.path.join(os.path.dirname(state_path), 'ultimo-ok'), 'w').write(time.strftime('%F %T') + ' ' + json.dumps(stats) + '\n')

def gana(A, B, sid, state_path):
    rel = sid if sid.endswith('.jsonl') else sid + '.jsonl'
    data = open(os.path.join(A.root, rel), 'rb').read()
    data = data[:data.rfind(b'\n') + 1]                     # solo líneas completas
    try:
        p = A.save_divergent(rel, B.read_all(rel))
        log('copia del hub guardada en', p)
    except Exception:
        pass
    B.replace(rel, base64.b64encode(data).decode())
    marca = dict(size=len(data), sha=hashlib.sha256(data).hexdigest(), de=HOST, cuando=time.strftime('%F %T'))
    B.gana_set(rel, marca)
    try:
        st = json.load(open(state_path))
    except Exception:
        st = {}
    st[rel] = [len(data), len(data)]
    json.dump(st, open(state_path, 'w'))
    log('GANA esta copia (%s, %d bytes): %s -> hub. Las demás máquinas la tomarán al cerrar allí la sesión.' % (HOST, len(data), rel))

def main():
    if '--serve-hub' in sys.argv:
        return serve_hub()
    lk = open('/tmp/conv-sync.lock', 'w')
    try:
        fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    import signal
    signal.signal(signal.SIGALRM, lambda *a: sys.exit('conv-sync: tope de 20 min superado (algo se ha colgado); se suelta todo y se reintenta en la siguiente pasada'))
    signal.alarm(1200)
    sdir = os.path.expanduser('~/.local/state/conv-sync'); os.makedirs(sdir, exist_ok=True)
    if '--servidor' in sys.argv:
        # el servidor también escribe en el hub: toma el MISMO bloqueo que los clientes (antes solo lo tomaban ellos y se podían pisar)
        hlk = open(os.path.join(os.path.dirname(HUB), '.conv-sync.lock'), 'w')
        for _ in range(120):
            try:
                fcntl.flock(hlk, fcntl.LOCK_EX | fcntl.LOCK_NB); break
            except OSError:
                time.sleep(1)
        else:
            log('hub ocupado más de 2 min: se salta esta pasada'); return
        home = os.path.expanduser('~/.claude')
        A = Local(os.path.join(home, 'projects', PROYECTO_HOME), home)
        B = Local(HUB, None, is_hub=True)
        # hub -> Claude del servidor: solo lo de los últimos 7 días; servidor -> hub: solo sesiones que vinieron del hub
        sync(A, B, 'servidor', 'hub', os.path.join(sdir, 'estado-servidor.json'), days=7, only_existing_to_B=True, comunes_siempre=True)
        huellas_locales(sdir)
        enviar_marcas()
        return
    if not SSH[-1]:
        sys.exit('conv-sync: define CONV_SYNC_SSH=usuario@servidor (o usa --servidor en el propio servidor)')
    home = os.path.expanduser('~/.claude')
    A = Local(os.path.join(home, 'projects', PROYECTO_HOME), home)
    B = Remote()
    try:
        if '--gana' in sys.argv:
            return gana(A, B, sys.argv[sys.argv.index('--gana') + 1], os.path.join(sdir, 'estado-hub.json'))
        sync(A, B, HOST, 'hub', os.path.join(sdir, 'estado-hub.json'))
    finally:
        B.close()
    huellas_locales(sdir)
    enviar_marcas()

if __name__ == '__main__':
    main()

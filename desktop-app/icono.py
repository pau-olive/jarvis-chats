"""Genera build/icon.png (512) y build/icon.ico (16-256) con la marca de Jarvis (J en un anillo, fondo #C4673F),
la misma que el icono de la app Android (android-app/.../drawable/ic_jarvis_foreground.xml).
Uso: python3 icono.py   (necesita Pillow)"""
import math, os
from PIL import Image, ImageDraw

S = 2048                       # se dibuja grande y se reduce (antialias)
NARANJA = (196, 103, 63, 255)
BLANCO = (255, 255, 255, 255)
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.22), fill=NARANJA)

# viewport del vector: 32x32, ocupando ~70 % del icono
k = S * 0.70 / 32
o = (S - 32 * k) / 2
P = lambda x, y: (o + x * k, o + y * k)

def trazo(ancho):
    return int(round(ancho * k))

# anillo: centro (16,16), r 12.5, trazo 2.4
cx, cy = P(16, 16); r = 12.5 * k; w = trazo(2.4)
d.ellipse([cx - r - w / 2, cy - r - w / 2, cx + r + w / 2, cy + r + w / 2], outline=BLANCO, width=w)

# J: palo (17.8,9.5)->(17.8,18.1) y arco r 3.9 hasta (10.7,20.3); extremos redondos
w = trazo(2.7)
def punto(x, y):
    X, Y = P(x, y); d.ellipse([X - w / 2, Y - w / 2, X + w / 2, Y + w / 2], fill=BLANCO)
d.line([P(17.8, 9.5), P(17.8, 18.1)], fill=BLANCO, width=w)
ccx, ccy = 13.9, 18.08; rr = 3.9
fin = math.degrees(math.atan2(20.3 - ccy, 10.7 - ccx))
X0, Y0 = P(ccx - rr, ccy - rr); X1, Y1 = P(ccx + rr, ccy + rr)
d.arc([X0 - w / 2, Y0 - w / 2, X1 + w / 2, Y1 + w / 2], 0, fin, fill=BLANCO, width=w)
punto(17.8, 9.5); punto(10.7, 20.3)

aqui = os.path.dirname(os.path.abspath(__file__))
grande = img.resize((512, 512), Image.LANCZOS)
grande.save(os.path.join(aqui, 'build', 'icon.png'))
img.resize((256, 256), Image.LANCZOS).save(os.path.join(aqui, 'build', 'icon.ico'),
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print('ok: build/icon.png, build/icon.ico')

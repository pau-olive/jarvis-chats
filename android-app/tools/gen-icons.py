#!/usr/bin/env python3
"""Genera los mipmaps PNG heredados (Android < 8) a partir de resources/icon-512.png.
Los iconos adaptativos y el splash son vectores (res/drawable/ic_jarvis_foreground.xml, ic_splash.xml).
Uso: python3 tools/gen-icons.py   (desde android-app/)"""
from pathlib import Path
from PIL import Image, ImageDraw

base = Path(__file__).resolve().parent.parent
src = Image.open(base / "resources/icon-512.png").convert("RGBA")
res = base / "android/app/src/main/res"
for dens, px in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
    d = res / f"mipmap-{dens}"
    d.mkdir(parents=True, exist_ok=True)
    sq = src.resize((px, px), Image.LANCZOS)
    sq.save(d / "ic_launcher.png", optimize=True)
    big = 4 * px
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, big - 1, big - 1), fill=255)
    rnd = Image.new("RGBA", (px, px), (0, 0, 0, 0))
    rnd.paste(sq, (0, 0), mask.resize((px, px), Image.LANCZOS))
    rnd.save(d / "ic_launcher_round.png", optimize=True)
    print(d.name, px)

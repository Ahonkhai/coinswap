"""Bake the two coin views per asset. Build-time only: Python, NumPy, SciPy and Pillow.

An orthographic render of a struck coin: the glyph from tools/relief (see tools/relief.mjs)
raised on a milled blank, brushed alloy catching a long key light and a blue fill. The same
geometry and lights in both views, so a coin flipping on the plate never jumps.

Run: node tools/relief.mjs && python tools/mint-coins.py
"""

import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

here = Path(__file__).resolve().parent
masks = here / "relief"
out = here.parent / "assets" / "minted"
out.mkdir(exist_ok=True)
sz = 640
v, u = np.mgrid[:sz, :sz].astype(np.float32)
u = (u + 0.5 - sz / 2) / (sz * 0.44)
v = -(v + 0.5 - sz / 2) / (sz * 0.44)


def rotation(yaw, pitch, roll):
    a, b, c = np.deg2rad([yaw, pitch, roll])
    s = np.sin
    k = np.cos
    return (
        np.array([[k(c), -s(c), 0], [s(c), k(c), 0], [0, 0, 1]])
        @ np.array([[1, 0, 0], [0, k(b), -s(b)], [0, s(b), k(b)]])
        @ np.array([[k(a), 0, s(a)], [0, 1, 0], [-s(a), 0, k(a)]])
    )


def unit(q):
    return q / np.maximum(0.00001, np.linalg.norm(q, axis=-1, keepdims=True))


def draw(symbol, role):
    metal = role == "near"
    M = rotation(-29, 32, -21) if metal else rotation(45, -14, 22)
    p = np.stack((u, v, u * 0), axis=-1) @ M
    d = M[2]
    top = 0.105
    z = (top - p[:, :, 2]) / d[2]
    f = p + z[:, :, None] * d
    r = np.hypot(f[:, :, 0], f[:, :, 1])
    face = r <= 1
    b = p[:, :, 0] * d[0] + p[:, :, 1] * d[1]
    a = d[0] ** 2 + d[1] ** 2
    det = b * b - a * (p[:, :, 0] ** 2 + p[:, :, 1] ** 2 - 1)
    t = (-b + np.sqrt(np.maximum(0, det))) / a
    side = p + t[:, :, None] * d
    wall = (det >= 0) & (abs(side[:, :, 2]) <= top)
    opaque = wall | face
    mask = np.asarray(Image.open(masks / f"{symbol}.png").convert("RGBA"))[:, :, 3] / 255.0
    N = mask.shape[0]
    yy, xx = np.mgrid[-1:1:complex(N), -1:1:complex(N)]
    rr = np.hypot(xx, yy)
    mask = gaussian_filter(mask, 2.2)
    h = (
        0.036 * mask
        + 0.023 * np.exp(-(((rr - 0.943) / 0.016) ** 2))
        + 0.008 * np.exp(-(((rr - 0.849) / 0.010) ** 2))
        + 0.008 * np.exp(-(((rr - 0.878) / 0.008) ** 2))
        - 0.033 * np.clip((rr - 0.975) / 0.025, 0, 1) ** 1.25
    )
    hy, hx = np.gradient(h, 2 / (N - 1))
    loc = [(1 - f[:, :, 1]) * (N - 1) * 0.5, (1 + f[:, :, 0]) * (N - 1) * 0.5]

    def sample(arr):
        return map_coordinates(arr, loc, order=1, mode="nearest")

    mark = sample(mask)
    normal = np.stack((-sample(hx), sample(hy), np.ones_like(u)), axis=-1)
    angle = np.arctan2(side[:, :, 1], side[:, :, 0])
    rib = 0.12 * np.sin(angle * 140)
    wallnorm = np.stack((np.cos(angle + rib), np.sin(angle + rib), u * 0 + 0.06), axis=-1)
    n = unit(np.where(face[:, :, None], normal, wallnorm) @ M.T)
    nz = n[:, :, 2]
    ref = n * (2 * nz[:, :, None]) - np.array([0, 0, 1])
    X, Y, Z = ref.transpose(2, 0, 1)
    # Brushed alloy catches a long key light, a narrow strip light and blue fill.
    fx, fy = f[:, :, 0], f[:, :, 1]
    diag = 0.74 * fx + 0.57 * fy
    broad = 0.5 + 0.5 * np.cos(2.7 * diag - 0.64)
    base = 0.52 + 0.19 * broad if metal else 0.30 + 0.22 * broad
    base = base + 0.042 * np.sin(15 * diag + 0.55 * fy) + 0.012 * np.sin(
        910 * r + 1.8 * np.sin(5 * np.arctan2(fy, fx))
    )
    base = np.where(face, base, 0.29 + 0.11 * np.cos(angle * 140))
    light = unit(np.array([-0.49, 0.63, 0.78]))
    diff = np.maximum(0, n @ light)
    env = (
        0.13
        + 0.33 * (0.5 + 0.5 * Y)
        + 0.34 * np.exp(-(((X + 0.58 * Y + 0.75) / 0.18) ** 2))
        + 0.39 * np.exp(-(((X - 0.40 * Y - 0.68) / 0.15) ** 2))
    )
    s = base * (0.44 + 0.56 * diff) + env * 0.53
    s += face * (0.11 * mark - 0.037 * gaussian_filter(mark, 6) * (1 - mark))
    s += 0.13 * np.exp(-(((r - 0.997) / 0.006) ** 2)) * face
    s += 0.05 * np.maximum(0, 1 - nz) ** 2
    steel = np.stack([s * 0.95, s * 0.98, s * 1.075], axis=-1)
    blue = (0.13 * np.maximum(0, -Y) + 0.115 * np.maximum(0, -fx)) * np.where(face, 0.62, 1)
    steel[:, :, 0] -= blue * 0.28
    steel[:, :, 2] += blue * 0.46
    steel += np.random.default_rng(19).normal(0, 0.0055, u.shape)[:, :, None]
    rgb = np.uint8(np.clip(steel, 0, 1) * 255)
    rgba = np.dstack((rgb, opaque.astype("uint8") * 255))
    image = Image.fromarray(rgba).resize((352, 352), Image.Resampling.LANCZOS)
    image.save(out / f"{symbol}-{role}.webp", "WEBP", quality=85, method=6)


symbols = sys.argv[1:] or sorted(path.stem for path in masks.glob("*.png"))
for symbol in symbols:
    for role in ("near", "far"):
        draw(symbol, role)
total = sum(path.stat().st_size for path in out.glob("*.webp"))
print(f"Minted {len(symbols)} assets, {len(list(out.glob('*.webp')))} views, {total} bytes total")

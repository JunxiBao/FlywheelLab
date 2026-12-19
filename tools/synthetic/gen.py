#!/usr/bin/env python3
"""Synthetic flywheel video generator with exact ground truth (PIL only)."""
import json, math, os, random, subprocess, sys
from PIL import Image, ImageDraw, ImageFilter, ImageChops

W, H = 800, 450
CX, CY, R = 400, 225, 190
OUT = os.path.dirname(os.path.abspath(__file__)) + '/videos'
os.makedirs(OUT, exist_ok=True)


def rnd(seed):
    return random.Random(seed)


def glow_marker(tex, pos, color, mr, glow=1.0):
    layer = Image.new('RGBA', tex.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x, y = pos
    halo = tuple(int(c * 0.9) for c in color) + (110,)
    d.ellipse([x - mr * 1.8, y - mr * 1.8, x + mr * 1.8, y + mr * 1.8], fill=halo)
    layer = layer.filter(ImageFilter.GaussianBlur(mr * 0.5))
    d = ImageDraw.Draw(layer)
    d.ellipse([x - mr, y - mr, x + mr, y + mr], fill=color + (255,))
    # bright core
    core = tuple(min(255, int(c + 0.5 * (255 - c))) for c in color)
    d.ellipse([x - mr * 0.45, y - mr * 0.45, x + mr * 0.45, y + mr * 0.45], fill=core + (255,))
    tex.alpha_composite(layer)


def make_tex(kind, marker, a0, fr, mr, seed, marker2=None):
    r = rnd(seed)
    S = 2 * R + 4
    c = S // 2
    tex = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(tex)
    if kind == 'metal':
        d.ellipse([c - R, c - R, c + R, c + R], fill=(58, 58, 62, 255))
        for _ in range(260):
            rr = r.uniform(10, R - 2)
            g = int(58 + r.uniform(-14, 14))
            a0_ = r.uniform(0, 360)
            d.arc([c - rr, c - rr, c + rr, c + rr], a0_, a0_ + r.uniform(20, 160), fill=(g, g, g + 3, 255), width=1)
        for _ in range(22):
            x = r.uniform(c - R * .8, c + R * .8)
            y = r.uniform(c - R * .8, c + R * .8)
            rad = r.uniform(8, 26)
            g = int(58 + r.uniform(-9, 9))
            d.ellipse([x - rad, y - rad, x + rad, y + rad], fill=(g, g, g + 2, 90))
        d.ellipse([c - 6, c - 6, c + 6, c + 6], fill=(150, 150, 155, 255))
    elif kind == 'wood':
        d.ellipse([c - R, c - R, c + R, c + R], fill=(196, 150, 100, 255))
        d.ellipse([c - R * .9, c - R * .9, c + R * .9, c + R * .9], outline=(170, 125, 80, 255), width=3)
        for _ in range(240):
            x0 = r.uniform(c - R, c + R)
            y0 = r.uniform(c - R, c + R)
            g = r.uniform(-18, 14)
            d.line([x0, y0, x0 + r.uniform(-30, 30), y0 + r.uniform(-8, 8)], fill=(int(190 + g), int(145 + g), int(95 + g), 255), width=1)
        # spoke cutouts (transparent windows)
        cut = Image.new('L', (S, S), 255)
        cd = ImageDraw.Draw(cut)
        for k in range(6):
            a = k * 60 + 30
            cd.pieslice([c - R * .84, c - R * .84, c + R * .84, c + R * .84], a - 19, a + 19, fill=0)
        cd.ellipse([c - R * .22, c - R * .22, c + R * .22, c + R * .22], fill=255)
        tex.putalpha(ImageChops.multiply(tex.split()[3], cut))
        d = ImageDraw.Draw(tex)
        for k in range(5):
            a = math.radians(k * 72 + 18)
            x, y = c + R * .93 * math.cos(a), c + R * .93 * math.sin(a)
            d.ellipse([x - 7, y - 7, x + 7, y + 7], fill=(95, 95, 100, 255))
        d.ellipse([c - 28, c - 28, c + 28, c + 28], fill=(240, 240, 242, 255))
    elif kind == 'white':
        d.ellipse([c - R, c - R, c + R, c + R], fill=(236, 236, 240, 255))
        for rr in (R * .96, R * .8, R * .55, R * .3):
            d.ellipse([c - rr, c - rr, c + rr, c + rr], outline=(160, 160, 170, 255), width=2)
        for k in range(24):
            a = math.radians(k * 15)
            L0 = .83 - (0.07 if k % 5 == 0 else 0) - (0.12 if k in (3, 11, 17) else 0)
            d.line([c + R * L0 * math.cos(a), c + R * L0 * math.sin(a), c + R * .95 * math.cos(a), c + R * .95 * math.sin(a)], fill=(90, 90, 100, 255), width=3 if k % 7 else 5)
        for (ang, fr2, rad2, col) in ((40, .66, 13, (70, 70, 80)), (155, .42, 9, (110, 110, 120)), (250, .62, 16, (60, 60, 70)), (300, .4, 7, (80, 80, 90))):
            a = math.radians(ang)
            d.ellipse([c + R * fr2 * math.cos(a) - rad2, c + R * fr2 * math.sin(a) - rad2, c + R * fr2 * math.cos(a) + rad2, c + R * fr2 * math.sin(a) + rad2], fill=col + (255,))
        d.ellipse([c - 10, c - 10, c + 10, c + 10], fill=(120, 120, 130, 255))
    elif kind == 'dark':
        d.ellipse([c - R, c - R, c + R, c + R], fill=(36, 41, 54, 255))
        for k in range(4):
            a = math.radians(k * 90 + 20)
            ex, ey = c + R * .85 * math.cos(a), c + R * .85 * math.sin(a)
            d.line([c, c, ex, ey], fill=(96, 106, 126, 255), width=16)
        d.ellipse([c - 18, c - 18, c + 18, c + 18], fill=(160, 165, 175, 255))
    tex = tex.filter(ImageFilter.GaussianBlur(0.5))
    mpos = None
    if marker is not None:
        mpos = (c + fr * R * math.cos(a0), c + fr * R * math.sin(a0))
        glow_marker(tex, mpos, marker, mr)
    if marker2 is not None:
        col2, ang2 = marker2
        glow_marker(tex, (c + fr * R * math.cos(ang2), c + fr * R * math.sin(ang2)), col2, mr)
    return tex, c


def butterfly():
    ov = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    for base in (0, 180):
        d.pieslice([CX - R, CY - R, CX + R, CY + R], base - 22, base + 22, fill=(255, 255, 255, 70))
    ov = ov.filter(ImageFilter.GaussianBlur(14))
    mask = Image.new('L', (W, H), 0)
    ImageDraw.Draw(mask).ellipse([CX - R, CY - R, CX + R, CY + R], fill=255)
    ov.putalpha(ImageChops.multiply(ov.split()[3], mask))
    return ov


def background(kind, seed, fruit=False):
    base = {'metal': (46, 46, 48), 'wood': (214, 192, 160), 'white': (70, 90, 110), 'dark': (200, 196, 188)}[kind]
    bg = Image.new('RGBA', (W, H), base + (255,))
    if fruit:
        d = ImageDraw.Draw(bg)
        d.ellipse([CX - 85, CY - 150, CX + 85, CY - 40], fill=(235, 130, 40, 255))
        d.ellipse([CX + 150, CY + 40, CX + 330, CY + 200], fill=(225, 110, 30, 255))
    return bg


def render(sc):
    name = sc['name']
    fps = sc.get('fps', 30)
    n = sc.get('frames', 150)
    rng = rnd(hash(name) & 0xFFFF)
    a0 = sc.get('a0', -0.6)
    tex, tc = make_tex(sc['kind'], sc.get('marker'), a0, sc.get('fr', .72), sc.get('mr', 12), 7, sc.get('marker2'))
    bg = background(sc['kind'], 1, sc.get('fruit', False))
    hl = butterfly() if sc.get('highlight') else None
    prof = sc['profile']
    proc = subprocess.Popen(
        ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(fps), '-i', '-',
         '-c:v', 'libx264', '-crf', str(sc.get('crf', 22)), '-pix_fmt', 'yuv420p', f'{OUT}/{name}.mp4'],
        stdin=subprocess.PIPE)
    truth = []
    shifts = []
    for i in range(n):
        t = i / fps
        th = prof(t)
        om = (prof(t + 1e-3) - prof(t - 1e-3)) / 2e-3
        blur = abs(om) * sc.get('exposure', 0.5) / fps
        sub = max(1, min(26, int(math.ceil(blur / 0.035))))
        sx = sy = 0
        if sc.get('drift'):
            sx = int(round(sc['drift'] * math.sin(t * 0.7)))
            sy = int(round(sc['drift'] * 0.6 * t / (n / fps)))
        if sc.get('shake'):
            sx += int(round(rng.uniform(-sc['shake'], sc['shake'])))
            sy += int(round(rng.uniform(-sc['shake'], sc['shake'])))
        acc = None
        for k in range(sub):
            thk = th + ((k + .5) / sub - .5) * om * sc.get('exposure', 0.5) / fps
            deg = math.degrees(thk)  # PIL rotate: positive = visual CCW  => image-angle decreases
            rot = tex.rotate(deg, resample=Image.BILINEAR)
            fr_ = bg.copy()
            fr_.alpha_composite(rot, (CX - tc + sx, CY - tc + sy))
            acc = fr_ if acc is None else Image.blend(acc, fr_, 1.0 / (k + 1))
        if hl is not None:
            acc.alpha_composite(hl, (sx, sy))
        # occlusion: opaque patch following the true marker for given frame ranges
        for (f0, f1) in sc.get('occlude', []):
            if f0 <= i <= f1:
                ang = a0 - th
                mx = CX + sx + sc.get('fr', .72) * R * math.cos(ang)
                my = CY + sy + sc.get('fr', .72) * R * math.sin(ang)
                ImageDraw.Draw(acc).ellipse([mx - 34, my - 34, mx + 34, my + 34], fill=(120, 90, 70, 255))
        for (f0, f1, y0, y1) in sc.get('bars', []):
            if f0 <= i <= f1:
                k = (i - f0) / max(1, f1 - f0)
                xx = CX - R * 1.1 + k * R * 2.2
                ImageDraw.Draw(acc).rectangle([xx - 30, y0, xx + 30, y1], fill=(205, 160, 135, 255))
        if sc.get('gradient'):
            g = Image.linear_gradient('L').rotate(30).resize((W, H))
            tint = Image.new('RGBA', (W, H), (255, 235, 200, 255))
            acc = Image.composite(tint, acc, g.point(lambda v: int(v * .28)))
            f = 1 + 0.14 * math.sin(i * 0.9)
            acc = acc.point(lambda v: min(255, int(v * f)) if True else v)
        acc = acc.convert('RGB')
        if sc.get('noise'):
            nz = Image.effect_noise((W, H), sc['noise']).convert('RGB')
            acc = ImageChops.add(acc, nz, 1.0, -128)
        proc.stdin.write(acc.tobytes())
        ang = a0 - th  # true image-angle of marker (atan2 in image coords)
        truth.append(ang)
        shifts.append((sx, sy))
    proc.stdin.close()
    proc.wait()
    mpos = (CX + sc.get('fr', .72) * R * math.cos(a0), CY + sc.get('fr', .72) * R * math.sin(a0))
    json.dump({'name': name, 'fps': fps, 'n': n, 'W': W, 'H': H, 'center': [CX, CY], 'R': R,
               'marker0': mpos, 'click': [mpos[0] + sc.get('click_dx', 0), mpos[1] + sc.get('click_dy', 0)],
               'truth': truth, 'shifts': shifts, 'hasMarker': sc.get('marker') is not None,
               'alpha': sc.get('alpha'), 'shake': sc.get('shake', 0)}, open(f'{OUT}/{name}.json', 'w'))
    print('done', name, flush=True)


def accel(alpha, th0=0.0, sign=1):
    return lambda t: th0 + sign * 0.5 * alpha * t * t


def reverse_profile(amp, period):
    return lambda t: amp * math.sin(2 * math.pi * t / period)


SC = [
    dict(name='s1_metal_red_fast', kind='metal', marker=(235, 40, 35), highlight=True, profile=accel(4.0), alpha=4.0, exposure=.5, noise=5),
    dict(name='s2_metal_red_extreme_blur', kind='metal', marker=(235, 40, 35), highlight=True, profile=accel(4.0), alpha=4.0, exposure=2.6, noise=5, click_dx=5, click_dy=-4),
    dict(name='s3_wood_red_shake', kind='wood', marker=(205, 20, 20), fr=.84, fruit=True, profile=accel(3.0, sign=-1), alpha=-3.0, exposure=.5, shake=2, noise=8, click_dx=-4, click_dy=4),
    dict(name='s4_white_blue_light', kind='white', marker=(30, 90, 230), profile=accel(3.5), alpha=3.5, exposure=.6, gradient=True, noise=6),
    dict(name='s5_dark_green_reversal', kind='dark', marker=(40, 250, 120), profile=reverse_profile(5.0, 4.0), exposure=.5, noise=4, frames=140),
    dict(name='s6_metal_red_occlusion', kind='metal', marker=(235, 40, 35), highlight=True, profile=accel(2.5), alpha=2.5, exposure=.5, occlude=[(50, 55)], noise=4),
    dict(name='s7_wood_magenta_small_60fps', kind='wood', marker=(220, 30, 190), fr=.84, mr=6, fps=60, frames=200, fruit=True, profile=accel(2.0), alpha=2.0, exposure=.5, noise=6, click_dx=2, click_dy=3),
    dict(name='s8_white_texture_only', kind='white', marker=None, profile=accel(3.0), alpha=3.0, exposure=.5, noise=6),
    dict(name='s9_wood_orange_marker', kind='wood', marker=(240, 130, 20), fr=.84, fruit=True, profile=accel(3.0), alpha=3.0, exposure=.5, noise=6),
    dict(name='s10_metal_red_slow_decel', kind='metal', marker=(235, 40, 35), highlight=True, profile=lambda t: 9.0 * t - 1.2 * t * t, alpha=-2.4, exposure=.5, noise=5, frames=120),
]

SC += [
    dict(name='s11_wood_red_drift_fast', kind='wood', marker=(205, 20, 20), fr=.84, fruit=True, fps=30, profile=accel(4.2), alpha=4.2, exposure=.8, drift=8, noise=7, frames=140),
    dict(name='s12_white_hand_bar', kind='white', marker=(220, 40, 40), fr=.72, profile=accel(3.0), alpha=3.0, exposure=.5, bars=[(40, 70, 190, 235), (100, 125, 150, 200)], noise=6),
    dict(name='s13_metal_green_lowlight_crf32', kind='metal', marker=(60, 235, 90), highlight=True, profile=accel(3.0, sign=-1), alpha=-3.0, exposure=.6, noise=16, crf=32),
    dict(name='s14_dark_yellow_fast24', kind='dark', marker=(250, 220, 30), fps=24, frames=110, profile=accel(4.2), alpha=4.2, exposure=.6, noise=5),
    dict(name='s15_white_marker_near_center', kind='white', marker=(30, 160, 60), fr=.36, mr=10, profile=accel(3.0), alpha=3.0, exposure=.5, noise=6),
    dict(name='s16_dark_two_markers', kind='dark', marker=(240, 50, 50), marker2=((50, 240, 80), 2.4), fr=.72, profile=accel(3.0, sign=-1), alpha=-3.0, exposure=.5, noise=5),
    dict(name='s17_wood_red_exposure1', kind='wood', marker=(205, 20, 20), fr=.84, fruit=True, profile=accel(3.8), alpha=3.8, exposure=1.0, noise=6),
    dict(name='s18_metal_red_big_click_offset', kind='metal', marker=(235, 40, 35), mr=14, highlight=True, profile=accel(3.0), alpha=3.0, exposure=.5, noise=5, click_dx=9, click_dy=-6),
    dict(name='s19_wood_reversal_fruit', kind='wood', marker=(205, 20, 20), fr=.84, fruit=True, profile=reverse_profile(4.2, 3.6), exposure=.5, noise=6, shake=1, frames=140),
    dict(name='s20_white_blue_shake_flicker', kind='white', marker=(30, 90, 230), profile=accel(3.5), alpha=3.5, exposure=.6, gradient=True, shake=3, noise=10, crf=28),
]

if __name__ == '__main__':
    only = sys.argv[1:]
    for sc in SC:
        if only and sc['name'] not in only:
            continue
        render(sc)

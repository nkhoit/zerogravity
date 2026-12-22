"""
Turns raw takes into the files the game ships: python art/audio/master.py
Needs numpy, scipy, soundfile and pyloudnorm. Reads art/audio/takes, writes public/audio and src/audio/manifest.json.

Two things matter here. Loops are built to be periodic past both ends, so the few milliseconds of delay an MP3
decoder adds cannot open a gap. Music is cut on bar lines, which works because the generated tracks hold their
tempo exactly.
"""
import json
import os

import numpy as np
import pyloudnorm
import scipy.signal as ss
import soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
TAKES = os.path.join(HERE, 'takes')
OUT = os.path.join(ROOT, 'public', 'audio')
SR = 48000
PAD = 0.12  # periodic padding on each side of a loop, seconds

# Chosen takes. Several takes under one name are variations the game picks between.
LOOPS = {
    'engineIdle': 'engineIdle.4', 'engineDrive': 'engineDrive.1', 'engineHigh': 'engineHigh.8', 'afterburner': 'afterburner.2',
    'wind': 'wind.1', 'airbrake': 'airbrake.7', 'scrape': 'scrape.4', 'recharge': 'recharge.1', 'rivalA': 'rival.8', 'rivalB': 'rival.5',
}
SHOTS = {
    'boost': ['boost.1', 'boost.3'], 'boostEnd': ['boostEnd.9'], 'boostEmpty': ['boostEmpty.10'], 'dashPad': ['dashPad.1', 'dashPad.4'],
    'wallHit': ['wallHit.2', 'wallHit.3', 'wallHit.4'], 'shipHit': ['shipHit.2', 'shipHit.3', 'shipHit.4'], 'land': ['land.1', 'land.2'],
    'passBy': ['passBy.1', 'passBy.2', 'passBy.4'], 'wrecked': ['wrecked.4'], 'lap': ['lap.3'], 'finalLap': ['finalLap.1'],
    'finish': ['finish.8'], 'crowd': ['crowd.3'], 'overtake': ['overtake.5'], 'overtaken': ['overtaken.7'],
    'uiMove': ['uiMove.1'], 'uiSelect': ['uiSelect.4'],
}
STEREO = {'boost', 'wrecked', 'finish', 'crowd', 'finalLap', 'wind'}

# Bars that make up each track. `lead` is what plays before the drop; `body` is the loop; `climax` is where the
# final lap jumps to, counted in bars from the start of the loop.
MUSIC = {
    'dnb': dict(take='dnb.1', bpm=174, drop=8, body=[(8, 72)], climax=48, lufs=-14.0),
    'rock': dict(take='rock.1', bpm=150, drop=8, body=[(8, 64)], climax=40, lufs=-14.0),
    # The model put its only quiet passage at the very end; it belongs in the middle.
    'trance': dict(take='trance.1', bpm=138, drop=8, body=[(8, 32), (56, 60), (32, 56)], climax=28, lufs=-14.0),
    'menu': dict(take='menu.2', bpm=96, drop=0, body=[(0, 16)], climax=0, lufs=-17.5),
    'results': dict(take='results.2', bpm=104, drop=0, body=[(0, 12)], climax=0, lufs=-17.0),
}
LEAD = 4.0  # seconds kept before the drop; the race countdown is 3.6
EARLY = 0.012  # cuts sit just ahead of the bar line so no attack is clipped


def load(name):
    for ext in ('wav', 'mp3'):
        path = os.path.join(TAKES, f'{name}.{ext}')
        if os.path.exists(path):
            x, sr = sf.read(path, always_2d=True)
            if sr != SR:
                g = np.gcd(sr, SR)
                x = ss.resample_poly(x, SR // g, sr // g)
            return x
    raise FileNotFoundError(name)


def highpass(x, hz):
    return ss.sosfiltfilt(ss.butter(2, hz, 'high', fs=SR, output='sos'), x, axis=0)


def retune(x, ratio):
    """Plays faster (ratio > 1) or slower, moving pitch with it."""
    n = int(len(x) / ratio)
    at = np.arange(n) * ratio
    return np.stack([np.interp(at, np.arange(len(x)), c) for c in x.T], 1)


def moment(x, seconds=0.1):
    """Loudest K-weighted window, the best single number for how loud a short sound feels."""
    m = pyloudnorm.Meter(SR)
    y = x.copy()
    for f in m._filters.values():
        y = f.apply_filter(y.T).T
    p = (y ** 2).sum(1)
    n = min(len(p), int(seconds * SR))
    return 10 * np.log10(ss.fftconvolve(p, np.ones(n) / n, 'valid').max() + 1e-12) - 0.691


def level(x, target, ceiling=0.89):
    x = x * 10 ** ((target - moment(x)) / 20)
    peak = np.abs(x).max()
    if peak > ceiling:  # soft clip only what sticks out
        knee = ceiling * 0.7
        a = np.abs(x)
        x = np.where(a > knee, np.sign(x) * (knee + (ceiling - knee) * np.tanh((a - knee) / (ceiling - knee))), x)
    return x


def write(rel, x, quality):
    path = os.path.join(OUT, rel + '.mp3')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    x = np.clip(x, -0.98, 0.98)
    sf.write(path, x if x.shape[1] == 2 else x[:, 0], SR, format='MP3', subtype='MPEG_LAYER_III', compression_level=quality, bitrate_mode='VARIABLE')
    return os.path.getsize(path)


def make_loop(x, fade=0.3):
    """Picks the loop length whose ends resemble each other most, then crossfades them."""
    x = x[int(0.05 * SR):len(x) - int(0.05 * SR)]
    n = int(fade * SR)
    m = x.mean(1)
    head = m[:n]
    lo, hi = int(len(m) * 0.72), len(m) - n
    c = ss.correlate(m[lo:hi + n], head, 'valid', method='fft')
    e = np.sqrt(np.maximum(ss.fftconvolve(m[lo:hi + n] ** 2, np.ones(n), 'valid'), 0) * (head ** 2).sum()) + 1e-9
    k = int(np.argmax(c / e))
    r, size = float(np.clip((c / e)[k], 0, 1)), lo + k
    t = np.linspace(0, np.pi / 2, n)[:, None]
    a, b = np.sin(t) ** 2, np.cos(t) ** 2
    # Keeps power level whatever the correlation between the two ends.
    norm = np.sqrt(a * a + b * b + 2 * a * b * r)
    out = x[:size].copy()
    out[:n] = (x[:n] * a + x[size:size + n] * b) / norm
    # Even out slow swells, which would otherwise repeat audibly.
    w = int(0.7 * SR)
    p = ss.fftconvolve(np.tile((out ** 2).mean(1), 3), np.hanning(w) / np.hanning(w).sum(), 'same')[size:2 * size]
    out *= np.sqrt(p.mean() / (np.maximum(p, 0) + 1e-12))[:, None]
    return out, r


def padded(loop):
    n = int(PAD * SR)
    return np.concatenate([loop[-n:], loop, loop[:n]])


def trim(x, before=0.003, floor=-38, rise=0.015):
    """Starts at the first audible sample, or just before the attack proper, so nothing answers late."""
    e = np.abs(x).max(1)
    on = max(np.argmax(e > e.max() * 10 ** (floor / 20)), np.argmax(e > e.max() * 0.1) - int(rise * SR))
    off = len(e) - np.argmax(e[::-1] > e.max() * 10 ** (-52 / 20))
    y = x[max(0, on - int(before * SR)):min(len(x), off + int(0.03 * SR))].copy()
    a, b = int(0.003 * SR), min(len(y) // 3, int(0.06 * SR))
    y[:a] *= np.linspace(0, 1, a)[:, None]
    y[-b:] *= np.linspace(1, 0, b)[:, None] ** 2
    return y


def main():
    manifest = {'loops': {}, 'shots': {}, 'music': {}}
    total = 0
    for name, take in LOOPS.items():
        x = highpass(load(take), 38)
        if name not in STEREO:
            x = x.mean(1, keepdims=True)
        loop, r = make_loop(x)
        rms = np.sqrt((loop ** 2).mean())
        loop = np.tanh(loop * (10 ** (-17 / 20) / rms) * 1.05) / 1.05
        total += write(f'sfx/{name}', padded(loop), 0.35)
        manifest['loops'][name] = [round(PAD, 5), round(PAD + len(loop) / SR, 5)]
        print(f'{name:12s} {take:14s} loop {len(loop) / SR:.3f} s, ends match {r:.2f}')

    shots = {n: [load(t) for t in ts] for n, ts in SHOTS.items()}
    horn = load('go.4')
    # The three lights and GO are one horn at two pitches, so they read as a set.
    light = retune(horn[int(0.05 * SR):int(0.30 * SR)], 0.749)
    light[-int(0.09 * SR):] *= np.linspace(1, 0, int(0.09 * SR))[:, None] ** 2
    shots['countdown'], shots['go'] = [light], [horn]
    shots['uiBack'] = [retune(shots['uiSelect'][0], 0.63)]
    warning = retune(load('lowEnergy.9')[:int(0.52 * SR)], 0.6)
    warning[-int(0.05 * SR):] *= np.linspace(1, 0, int(0.05 * SR))[:, None]
    shots['lowEnergy'] = [ss.sosfiltfilt(ss.butter(2, 3500, 'low', fs=SR, output='sos'), warning, axis=0)]
    for name, takes in shots.items():
        files = []
        for i, x in enumerate(takes):
            x = highpass(x, 26)
            if name not in STEREO:
                x = x.mean(1, keepdims=True)
            if name == 'passBy':
                # The whoosh has to peak as the rival draws level, not half a second later.
                p = ss.fftconvolve((x ** 2).sum(1), np.ones(2400) / 2400, 'same')
                x = x[max(0, int(p.argmax()) - int(0.14 * SR)):]
                x[:2400] *= np.linspace(0, 1, 2400)[:, None] ** 2
            x = level(trim(x), -16)
            file = name if len(takes) == 1 else f'{name}{i + 1}'
            total += write(f'sfx/{file}', x, 0.35)
            files.append(file)
            print(f'{file:12s} {len(x) / SR:.2f} s  peak {np.abs(x).max():.2f}  loudest {moment(x):.1f}')
        manifest['shots'][name] = files
    print(f'effects {total / 1e6:.2f} MB')

    meter = pyloudnorm.Meter(SR)
    for name, d in MUSIC.items():
        x = load(d['take'])
        bar = 240 / d['bpm']
        early = EARLY if d['drop'] else 0
        at = lambda b: int(round((b * bar - early) * SR))
        body = []
        n = int(0.01 * SR)
        for i, (a, b) in enumerate(d['body']):
            seg = x[at(a):at(b)].copy()
            prev = d['body'][i - 1][1]
            if prev != a:  # a splice, or the loop seam: let the outgoing bar ring under the first 10 ms
                tail = x[at(prev):at(prev) + n]
                fade = np.linspace(1, 0, len(tail))[:, None]
                seg[:len(tail)] = seg[:len(tail)] * np.sqrt(1 - fade ** 2 if early else 1) + tail * fade
            body.append(seg)
        loop = np.concatenate(body)
        lead = x[max(0, at(d['drop']) - int(LEAD * SR)):at(d['drop'])].copy()
        if len(lead):
            f = int(0.35 * SR)
            lead[:f] *= np.linspace(0, 1, f)[:, None] ** 2
        gain = 10 ** ((d['lufs'] - meter.integrated_loudness(loop)) / 20)
        pre = lead if len(lead) else loop[-int(PAD * SR):]
        whole = np.concatenate([pre, loop, loop[:int(0.5 * SR)]]) * gain
        size = write(f'music/{name}', whole, 0.2)
        total += size
        start = len(pre) / SR
        manifest['music'][name] = {'bpm': d['bpm'], 'start': round(start, 5), 'end': round(start + len(loop) / SR, 5), 'climax': round(start + d['climax'] * bar, 5)}
        print(f'{name:8s} loop {len(loop) / SR:.2f} s = {len(loop) / SR / bar:.2f} bars, drop at {start:.2f} s, peak {np.abs(whole).max():.2f}, {size / 1e6:.2f} MB')
    with open(os.path.join(ROOT, 'src', 'audio', 'manifest.json'), 'w', newline='\n') as f:
        json.dump(manifest, f, indent=1)
        f.write('\n')
    print(f'total {total / 1e6:.2f} MB')


if __name__ == '__main__':
    main()

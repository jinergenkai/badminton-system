"""Smash / overhead form report from a finished pipeline run (pose + players + hits + report).

    .venv/Scripts/python tools/smash_form.py outputs/<name> [--video data/videos/<name>.mp4]

For every overhead stroke (smash, clear, overhead drop) of every player it measures, from the
hitter's keypoints around the contact frame:

  reach      contact wrist height / standing height  (arm reaching up, ideal >= ~1.25)
  elbow_ext  shoulder-elbow-wrist angle at contact  (straight arm at contact, ideal >= ~150 deg)
  elbow_up   elbow height - shoulder height at the backswing  (elbow cocked high, ideal >= 0)
  off_arm    non-racket wrist - shoulder height at the backswing  (pointing arm up, ideal >= 0)
  turn       shoulder width in the image at contact / at the backswing  (> 1 = body turned
             side-on, then rotated square into the hit; ~1 = hit from a square stance)
  front_m    contact point in front of the body, towards the net (physics contact vs feet)
  knee       front knee angle at the backswing (loaded legs < ~160 deg)

Then links them to shuttle speed (smashes) and writes a contact sheet per stroke
(backswing / -2 / contact / +3 frames, skeleton drawn) so the form can be seen, not only read.
Heights come from the pipeline's 3D lift (metres, reliable); angles from the 2D image (approximate,
they depend on the camera angle: compare a player with himself, same camera, not across videos).
"""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import pandas as pd

NOSE, L_SH, R_SH, L_EL, R_EL, L_WR, R_WR, L_HIP, R_HIP, L_KN, R_KN, L_AN, R_AN = 0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16
BONES = [(5, 7), (7, 9), (6, 8), (8, 10), (5, 6), (5, 11), (6, 12), (11, 12), (11, 13), (13, 15), (12, 14), (14, 16)]
OVERHEAD = {'smash', 'clear', 'drop'}


def angle(a, b, c):
    u, v = a - b, c - b
    cos = u @ v / (np.linalg.norm(u) * np.linalg.norm(v) + 1e-9)
    return float(np.degrees(np.arccos(np.clip(cos, -1, 1))))


def load(out):
    pose = np.load(out / 'pose.npz')
    pl = pd.read_csv(out / 'players.csv')
    k3d = np.load(out / 'players_k3d.npy')
    rep = json.load(open(out / 'report.json', encoding='utf-8'))
    hits = json.load(open(out / 'hits.json'))
    return pose, pl, k3d, rep, hits


def track(pl, player, f0, f1):
    """players.csv rows of one player (0-based id) in [f0, f1], one per frame."""
    r = pl[(pl.player == player) & (pl.frame >= f0) & (pl.frame <= f1)]
    return r.drop_duplicates('frame').set_index('frame')


def measure(shot, pl, k3d, pose, hits, height):
    p = shot['player'] - 1
    fc = shot['frame']
    if fc < 0:
        return None
    rows = track(pl, p, fc - 25, fc + 6)
    if fc not in rows.index:
        near = rows.index[np.abs(rows.index - fc) <= 2]
        if not len(near):
            return None
        fc = int(near[np.argmin(np.abs(near - fc))])
    K3 = {f: k3d[int(r)] for f, r in zip(rows.index, rows['_row'])}
    K2 = {f: pose['kpts'][int(d)] for f, d in zip(rows.index, rows['det'])}
    # contact = the frame near the detected hit with a wrist highest (full reach). The racket hand
    # is that wrist, per stroke: seen from behind, the pose model often swaps the person's left and
    # right, so the player's "dominant hand" label cannot pick the keypoint. An overhead stroke
    # needs that wrist above the head, else the hit was given to the wrong player.
    around = [f for f in rows.index if fc - 2 <= f <= fc + 1]
    fc = max(around, key=lambda f: K3[f][[L_WR, R_WR], 2].max())
    hand = 'R' if K3[fc][R_WR, 2] >= K3[fc][L_WR, 2] else 'L'
    WR, EL, SH = (R_WR, R_EL, R_SH) if hand == 'R' else (L_WR, L_EL, L_SH)
    oWR, oSH = (L_WR, L_SH) if hand == 'R' else (R_WR, R_SH)
    if K3[fc][WR, 2] < K3[fc][NOSE, 2] + 0.05:
        return None
    # backswing = the "trophy" position: shortly before contact, when the non-racket arm is highest
    # (players point it at the shuttle while the racket is cocked behind the head)
    pre = [f for f in rows.index if fc - 15 <= f <= fc - 3]
    if len(pre) < 4:
        return None
    fb = max(pre, key=lambda f: K3[f][oWR, 2] - K3[f][oSH, 2])
    c3, b3, c2, b2 = K3[fc], K3[fb], K2[fc], K2[fb]
    sw_c = np.linalg.norm(c2[L_SH] - c2[R_SH])
    sw_b = np.linalg.norm(b2[L_SH] - b2[R_SH])
    torso = np.linalg.norm((b2[L_SH] + b2[R_SH]) / 2 - (b2[L_HIP] + b2[R_HIP]) / 2)
    front_knee = (L_KN, L_HIP, L_AN) if hand == 'R' else (R_KN, R_HIP, R_AN)
    m = dict(
        frame=fc, backswing=fb, player=shot['player'], type=shot['type'], hand=hand,
        speed_kmh=shot.get('speed_kmh'), speed_ok=shot.get('speed_reliable'), jump=shot.get('jump'),
        reach=round(float((shot.get('contact_height_m') or c3[WR, 2]) / height), 2),
        elbow_ext=round(angle(c2[SH], c2[EL], c2[WR])),
        elbow_up=round(float(b3[EL, 2] - b3[SH, 2]), 2),
        off_arm=round(float(b3[oWR, 2] - b3[oSH, 2]), 2),
        turn=round(float(sw_c / (sw_b + 1e-6)), 2),
        side_on=round(float(sw_b / (torso + 1e-6)), 2),
        knee=round(angle(b2[front_knee[1]], b2[front_knee[0]], b2[front_knee[2]])),
    )
    h = [x for x in hits if x['player'] == p and abs(x['frame'] - fc) <= 3 and x.get('contact')]
    if h:
        r = rows.loc[fc]
        towards_net = 1 if r['Y'] < 0 else -1
        m['front_m'] = round(float((h[0]['contact'][1] - r['Y']) * towards_net), 2)
    return m


RULES = [  # metric, good if, threshold, what to tell the player
    ('reach', '>=', 1.22, 'chạm cầu thấp: vươn thẳng tay, đánh cầu ở điểm cao nhất'),
    ('elbow_ext', '>=', 150, 'tay còn co lúc chạm cầu: duỗi thẳng tay khi chạm'),
    ('elbow_up', '>=', -0.05, 'khuỷu tay thấp lúc vung: nâng khuỷu ngang/hơn vai'),
    ('off_arm', '>=', -0.10, 'tay không cầm vợt buông thõng: giơ tay trái chỉ cầu, kéo xuống khi đánh'),
    ('side_on', '<=', 0.55, 'đứng chính diện khi chuẩn bị: xoay nghiêng người, vai trái hướng lưới'),
    ('turn', '>=', 1.15, 'không xoay thân khi đánh: xoay hông-vai từ nghiêng sang chính diện'),
    ('front_m', '>=', 0.0, 'chạm cầu sau đầu: lùi chân về sau để cầu ở trước mặt'),
]


def verdicts(m):
    out = []
    for k, op, t, msg in RULES:
        v = m.get(k)
        if v is None:
            continue
        ok = v >= t if op == '>=' else v <= t
        if not ok:
            out.append((k, msg))
    return out


def draw(img, k, s, color):
    for a, b in BONES:
        if s[a] > 0.3 and s[b] > 0.3:
            cv2.line(img, tuple(map(int, k[a])), tuple(map(int, k[b])), color, 3, cv2.LINE_AA)
    for j in range(5, 17):
        if s[j] > 0.3:
            cv2.circle(img, tuple(map(int, k[j])), 4, (255, 255, 255), -1, cv2.LINE_AA)


def sheet(cap, pose, pl, m, path):
    p = m['player'] - 1
    fc, fb = m['frame'], m['backswing']
    rows = track(pl, p, fb, fc + 3)
    frames = [fb, (fb + fc) // 2, fc - 1, fc, fc + 3]
    tiles = []
    for f in frames:
        if f not in rows.index:
            near = rows.index[np.argmin(np.abs(rows.index - f))]
            f = int(near)
        cap.set(cv2.CAP_PROP_POS_FRAMES, f)
        ok, img = cap.read()
        if not ok:
            continue
        d = int(rows.loc[f, 'det'])
        k, s = pose['kpts'][d], pose['scores'][d]
        draw(img, k, s, (0, 200, 255) if f == fc else (80, 255, 80))
        vis = k[s > 0.3]
        x0, y0 = vis.min(0)
        x1, y1 = vis.max(0)
        hgt = max(y1 - y0, 120)
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        half = hgt * 0.75
        X0, Y0 = int(max(cx - half, 0)), int(max(cy - half, 0))
        X1, Y1 = int(min(cx + half, img.shape[1])), int(min(cy + half, img.shape[0]))
        crop = cv2.resize(img[Y0:Y1, X0:X1], (360, 360))
        label = {fb: 'chuan bi', fc: 'CHAM CAU'}.get(f, f'{f - fc:+d}')
        cv2.putText(crop, label, (8, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2, cv2.LINE_AA)
        tiles.append(crop)
    if tiles:
        cv2.imwrite(str(path), np.hstack(tiles))


def md_table(df):
    cols = list(df.columns)
    rows = ['| ' + ' | '.join(cols) + ' |', '|' + '---|' * len(cols)]
    rows += ['| ' + ' | '.join('' if pd.isna(v) else str(v) for v in r) + ' |' for r in df.itertuples(index=False)]
    return '\n'.join(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out')
    ap.add_argument('--video')
    a = ap.parse_args()
    out = Path(a.out)
    pose, pl, k3d, rep, hits = load(out)
    pl['_row'] = np.arange(len(pl))
    pl.index = pd.RangeIndex(len(pl))
    players = {v['player']: v for v in rep['players'].values()}
    hand_of = {v['player']: v.get('dominant_hand', 'R') for v in players.values()}
    height = {v['player']: v.get('height_m') or 1.7 for v in players.values()}

    res = []
    for s in rep['shots']:
        if s.get('stroke_height') != 'overhead' or s['type'] not in OVERHEAD:
            continue
        s = dict(s, hand=hand_of.get(s['player'], 'R'))
        m = measure(s, pl, k3d, pose, hits, height.get(s['player'], 1.7))
        if m:
            m['time_s'] = s.get('time_s')
            res.append(m)
    df = pd.DataFrame(res)
    df.to_csv(out / 'smash_form.csv', index=False)

    sheets = out / 'form_sheets'
    sheets.mkdir(exist_ok=True)
    cap = cv2.VideoCapture(a.video) if a.video else None

    lines = [f'# Dáng đánh trên đầu — {out.name}', '',
             'Chỉ số đo trên khung xương quanh lúc chạm cầu. Góc đo trên ảnh 2D nên chỉ so một người với chính mình, cùng góc máy.', '']
    for pid, g in df.groupby('player'):
        pinfo = players.get(pid, {})
        lines += [f"## P{pid} — {pinfo.get('side', '?')}, cao {height.get(pid, 0):.2f} m, tay {hand_of.get(pid)}", '']
        lines.append(f"{len(g)} cú trên đầu: " + ', '.join(f'{k} {v}' for k, v in g['type'].value_counts().items()))
        med = g[['reach', 'elbow_ext', 'elbow_up', 'off_arm', 'side_on', 'turn', 'knee'] + (['front_m'] if 'front_m' in g else [])].median()
        lines += ['', '| chỉ số | trung vị | ngưỡng tốt |', '|---|---|---|']
        for k, op, t, msg in RULES:
            if k in med and not np.isnan(med[k]):
                lines.append(f'| {k} | {med[k]:.2f} | {op} {t} |')
        lines.append(f"| knee | {med['knee']:.0f}° | <= 160 |")
        bad = {}
        for _, m in g.iterrows():
            for k, msg in verdicts(m):
                bad.setdefault(msg, 0)
                bad[msg] += 1
        if bad:
            lines += ['', '**Lỗi lặp lại** (số cú / tổng):']
            for msg, n in sorted(bad.items(), key=lambda x: -x[1]):
                lines.append(f'- {msg} — {n}/{len(g)}')
        sm = g[(g.type == 'smash') & g.speed_ok.fillna(False).astype(bool)]
        if len(sm) >= 4:
            lines += ['', f'**Liên hệ với tốc độ đập** ({len(sm)} cú đo tốc độ tin cậy, hệ số tương quan):']
            for k in ['reach', 'elbow_ext', 'elbow_up', 'off_arm', 'turn', 'front_m']:
                if k in sm and sm[k].notna().sum() >= 4:
                    lines.append(f'- {k}: {sm[k].corr(sm.speed_kmh):+.2f}')
        lines.append('')
        if cap is not None:
            for _, m in g.iterrows():
                name = f"P{pid}_{m['type']}_{int(m['frame'])}.jpg"
                sheet(cap, pose, pl, m, sheets / name)

    lines += ['## Từng cú', '', md_table(df) if len(df) else '(không có cú nào)']
    (out / 'smash_form.md').write_text('\n'.join(lines), encoding='utf-8')
    print(f'{len(df)} overhead strokes -> {out / "smash_form.md"}')


if __name__ == '__main__':
    main()

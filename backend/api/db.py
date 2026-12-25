#!/usr/bin/env python3
"""Lớp dữ liệu SQLite cho backend/api.

Giữ mọi truy cập DB ở một chỗ. Elo/thắng/thua tính LẠI từ đầu trên toàn bộ
matches mỗi lần sync — dữ liệu nhỏ, cách này đơn giản và luôn đúng, không phải
cộng dồn dễ lệch.
"""
from __future__ import annotations

import os
import sqlite3
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
DB_PATH = os.environ.get("DB_PATH") or str(HERE / "data" / "badminton.db")
SCHEMA = HERE / "schema.sql"

K_FACTOR = 32          # bước điều chỉnh Elo mỗi trận
BASE_ELO = 1000.0
# Người mới: K lớn hơn trong N trận đầu để Elo nhanh về đúng trình.
K_NEW = 48
NEW_GAMES = 10

# Trình độ host chọn -> Elo khởi điểm. '' = chưa đặt (= Trung bình, 1000).
# Giữ cùng thứ tự/khóa với web/src/lib/levels.js.
LEVELS = {
    "newbie": ("Newbie", 800.0),
    "yeu": ("Yếu", 900.0),
    "tb-yeu": ("TB yếu", 950.0),
    "tb": ("Trung bình", 1000.0),
    "kha": ("Khá", 1100.0),
    "gioi": ("Giỏi", 1200.0),
}


def base_elo(level: str) -> float:
    return LEVELS.get(level or "", ("", BASE_ELO))[1]

# Khách vãng lai: tạo trên web (không có trong sổ tiền). id 'g-<hex>' — id sổ
# tiền là base36 chữ+số, không có '-', nên không bao giờ trùng.
GUEST_SOURCE = "guest"
GUEST_MARK = "*"       # đuôi tên ngắn trên band/bảng: "Tuấn*"
SHORT_MAX = 8          # = PlayerService.shortMax phía Flutter


def guest_short(name: str, short: str = "") -> str:
    """Tên ngắn cho khách, luôn kết thúc bằng GUEST_MARK và vừa SHORT_MAX ký tự."""
    import re
    base = (short or "").strip().rstrip(GUEST_MARK).strip()
    if not base:
        # "Tuấn (bạn An)" -> "Tuấn"; "Nguyễn Văn Tuấn" -> "Tuấn" (tên gọi ở cuối)
        clean = re.sub(r"\(.*?\)|\[.*?\]", " ", name or "")
        parts = [re.sub(r"[^\w]", "", w) for w in clean.split()]
        parts = [w for w in parts if w]
        base = parts[-1] if parts else "Khach"
    return base[: SHORT_MAX - len(GUEST_MARK)] + GUEST_MARK


def today_vn() -> str:
    """Ngày hôm nay ở VN (YYYY-MM-DD), không phụ thuộc TZ của container."""
    from datetime import datetime, timedelta, timezone
    return datetime.now(timezone(timedelta(hours=7))).strftime("%Y-%m-%d")


def connect() -> sqlite3.Connection:
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    return con


def init_db() -> None:
    con = connect()
    try:
        con.executescript(SCHEMA.read_text(encoding="utf-8"))
        # migrate: cột level cho DB tạo trước khi có trình độ (SQLite không có ADD COLUMN IF NOT EXISTS)
        cols = {r[1] for r in con.execute("PRAGMA table_info(players)")}
        if "level" not in cols:
            con.execute("ALTER TABLE players ADD COLUMN level TEXT NOT NULL DEFAULT ''")
        if "host" not in cols:
            con.execute("ALTER TABLE players ADD COLUMN host INTEGER NOT NULL DEFAULT 0")
        con.commit()
    finally:
        con.close()


def players_count() -> int:
    con = connect()
    try:
        return con.execute("SELECT COUNT(*) FROM players").fetchone()[0]
    finally:
        con.close()


def upsert_player(con: sqlite3.Connection, p: dict) -> str:
    """Thêm/cập nhật người chơi. KHÔNG đụng elo/wins/losses/played (do tính lại).
    Giữ nguyên avatar cũ nếu lần này không gửi (tránh xoá ảnh khi Flutter đẩy lên)."""
    pid = str(p.get("id") or "").strip()
    if not pid:
        raise ValueError("player cần 'id'")
    row = con.execute("SELECT id FROM players WHERE id=?", (pid,)).fetchone()
    name = str(p.get("name") or "").strip() or "?"
    short = str(p.get("short") or "").strip()
    avatar = p.get("avatar")
    phone_id = str(p.get("phone_id") or "").strip()
    source = str(p.get("source") or "billbook").strip()
    if row is None:
        con.execute(
            "INSERT INTO players(id,name,short,avatar,phone_id,source) VALUES(?,?,?,?,?,?)",
            (pid, name, short, avatar or "", phone_id, source),
        )
    else:
        # avatar None -> giữ cũ; '' hoặc chuỗi -> ghi đè
        if avatar is None:
            con.execute(
                "UPDATE players SET name=?, short=COALESCE(NULLIF(?,''),short),"
                " phone_id=COALESCE(NULLIF(?,''),phone_id), updated_at=datetime('now') WHERE id=?",
                (name, short, phone_id, pid),
            )
        else:
            con.execute(
                "UPDATE players SET name=?, short=COALESCE(NULLIF(?,''),short), avatar=?,"
                " phone_id=COALESCE(NULLIF(?,''),phone_id), updated_at=datetime('now') WHERE id=?",
                (name, short, avatar, phone_id, pid),
            )
        # khách được thêm vào sổ tiền (nút "Lấy người từ Xếp sân", giữ nguyên id) -> thành viên:
        # bỏ nhãn khách, dấu * trên tên ngắn, và hiện lại nếu từng bị ẩn
        if source == "billbook":
            con.execute("UPDATE players SET source='billbook', active=1, short=RTRIM(short, ?)"
                        " WHERE id=? AND source=?", (GUEST_MARK, pid, GUEST_SOURCE))
    return pid


def _with_guest(row) -> dict:
    d = dict(row)
    d["guest"] = d.get("source") == GUEST_SOURCE
    if "host" in d:
        d["host"] = bool(d["host"])
    return d


def roster(active_only: bool = False) -> list[dict]:
    con = connect()
    try:
        sql = ("SELECT id,name,short,avatar,active,phone_id,elo,wins,losses,played,source,level,host"
               " FROM players")
        if active_only:
            sql += " WHERE active=1"
        sql += " ORDER BY name COLLATE NOCASE"
        return [_with_guest(r) for r in con.execute(sql).fetchall()]
    finally:
        con.close()


def add_guest(con: sqlite3.Connection, name: str, short: str = "") -> dict:
    """Tạo khách vãng lai. Trùng tên với một khách đang active -> trả lại người cũ
    (bấm 2 lần không ra 2 người)."""
    import secrets
    name = (name or "").strip()
    if not name:
        raise ValueError("khách cần tên")
    if len(name) > 60:
        raise ValueError("tên quá dài")
    row = con.execute(
        "SELECT id FROM players WHERE source=? AND active=1 AND name=? COLLATE NOCASE",
        (GUEST_SOURCE, name),
    ).fetchone()
    if row is not None:
        pid = row["id"]
    else:
        pid = "g-" + secrets.token_hex(4)
        con.execute(
            "INSERT INTO players(id,name,short,avatar,source) VALUES(?,?,?,?,?)",
            (pid, name, guest_short(name, short), "", GUEST_SOURCE),
        )
    return _with_guest(con.execute(
        "SELECT id,name,short,avatar,active,phone_id,elo,wins,losses,played,source"
        " FROM players WHERE id=?", (pid,)).fetchone())


def hide_guest(con: sqlite3.Connection, pid: str) -> bool:
    """Ẩn khách (active=0). Chỉ khách — người của sổ tiền không ẩn ở đây được.
    Trận cũ giữ nguyên, Elo vẫn tính."""
    cur = con.execute("UPDATE players SET active=0, updated_at=datetime('now')"
                      " WHERE id=? AND source=?", (str(pid or ""), GUEST_SOURCE))
    return cur.rowcount > 0


def set_level(con: sqlite3.Connection, pid: str, level: str) -> bool:
    """Đặt trình độ (Elo khởi điểm) rồi tính lại toàn bộ Elo. level '' = bỏ đặt."""
    level = (level or "").strip()
    if level and level not in LEVELS:
        raise ValueError("trình độ không hợp lệ: " + level)
    cur = con.execute("UPDATE players SET level=?, updated_at=datetime('now') WHERE id=?", (level, str(pid or "")))
    if cur.rowcount == 0:
        return False
    recompute_ratings(con)
    return True


def set_host(con: sqlite3.Connection, pid: str, host: bool) -> bool:
    """Đánh dấu người tổ chức sân (host). Chỉ là nhãn hiển thị — không đổi Elo/quyền."""
    cur = con.execute("UPDATE players SET host=?, updated_at=datetime('now') WHERE id=?",
                      (1 if host else 0, str(pid or "")))
    return cur.rowcount > 0


def unknown_ids(con: sqlite3.Connection, ids) -> list[str]:
    """Các id người chơi không có trong bảng players (vd 'p12' từ phone chưa nối)."""
    out = []
    for pid in sorted({str(x) for x in ids if str(x).strip()}):
        if con.execute("SELECT 1 FROM players WHERE id=?", (pid,)).fetchone() is None:
            out.append(pid)
    return out


def save_match(con: sqlite3.Connection, m: dict) -> str:
    """Lưu một trận + thành phần đội. Idempotent theo match id (replace)."""
    mid = str(m.get("id") or "").strip()
    if not mid:
        raise ValueError("match cần 'id'")
    team_a = [str(x) for x in (m.get("team_a") or []) if str(x).strip()]
    team_b = [str(x) for x in (m.get("team_b") or []) if str(x).strip()]
    con.execute(
        "INSERT OR REPLACE INTO matches(id,session_id,played_at,ended_at,team_a_score,"
        "team_b_score,winner,rally_sequence,duration_seconds,video_url,source)"
        " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        (
            mid, str(m.get("session_id") or ""), str(m.get("played_at") or ""),
            str(m.get("ended_at") or ""), int(m.get("team_a_score") or 0),
            int(m.get("team_b_score") or 0), str(m.get("winner") or ""),
            str(m.get("rally_sequence") or ""), int(m.get("duration_seconds") or 0),
            str(m.get("video_url") or ""), str(m.get("source") or "phone"),
        ),
    )
    con.execute("DELETE FROM match_players WHERE match_id=?", (mid,))
    for pid in team_a:
        con.execute("INSERT OR IGNORE INTO match_players(match_id,player_id,team) VALUES(?,?,?)",
                    (mid, pid, "A"))
    for pid in team_b:
        con.execute("INSERT OR IGNORE INTO match_players(match_id,player_id,team) VALUES(?,?,?)",
                    (mid, pid, "B"))
    return mid


def _elo_replay(con: sqlite3.Connection):
    """Chạy lại Elo theo thứ tự thời gian. Trả (rating, stat, events):
    events = mỗi trận có kết quả: {id, a, b, winner, ra, rb, before{pid:elo}, delta{pid:+/-}}.
    Đôi: dùng elo trung bình đội, cập nhật đều cho từng người trong đội."""
    base = {r["id"]: base_elo(r["level"]) for r in con.execute("SELECT id, level FROM players")}
    rating: dict[str, float] = {}
    stat: dict[str, list[int]] = {}  # pid -> [wins, losses, played]
    events: list[dict] = []

    def r(pid: str) -> float:
        return rating.setdefault(pid, base.get(pid, BASE_ELO))

    def s(pid: str) -> list[int]:
        return stat.setdefault(pid, [0, 0, 0])

    rows = con.execute(
        "SELECT id,winner FROM matches WHERE winner IN ('A','B')"
        " ORDER BY CASE WHEN played_at='' THEN created_at ELSE played_at END, id"
    ).fetchall()
    for mr in rows:
        mid, winner = mr["id"], mr["winner"]
        mps = con.execute("SELECT player_id,team FROM match_players WHERE match_id=?",
                          (mid,)).fetchall()
        a = [x["player_id"] for x in mps if x["team"] == "A"]
        b = [x["player_id"] for x in mps if x["team"] == "B"]
        if not a or not b:
            continue
        ra = sum(r(p) for p in a) / len(a)
        rb = sum(r(p) for p in b) / len(b)
        ea = 1.0 / (1.0 + 10 ** ((rb - ra) / 400))
        eb = 1.0 - ea
        sa = 1.0 if winner == "A" else 0.0
        sb = 1.0 - sa
        before = {p: r(p) for p in a + b}
        # K theo từng người: N trận đầu dùng K_NEW (tính trước khi cộng trận này)
        k = lambda p: K_NEW if s(p)[2] < NEW_GAMES else K_FACTOR  # noqa: E731
        delta = {}
        for p in a:
            delta[p] = k(p) * (sa - ea)
            rating[p] = r(p) + delta[p]
            st = s(p); st[2] += 1; st[0 if winner == "A" else 1] += 1
        for p in b:
            delta[p] = k(p) * (sb - eb)
            rating[p] = r(p) + delta[p]
            st = s(p); st[2] += 1; st[0 if winner == "B" else 1] += 1
        events.append({"id": mid, "a": a, "b": b, "winner": winner, "ra": ra, "rb": rb,
                       "before": before, "delta": delta})
    return rating, stat, events


def recompute_ratings(con: sqlite3.Connection) -> None:
    """Tính lại elo/wins/losses/played cho mọi người từ đầu, theo thứ tự thời gian."""
    base = {r["id"]: base_elo(r["level"]) for r in con.execute("SELECT id, level FROM players")}
    rating, stat, _ = _elo_replay(con)
    # reset rồi ghi lại cho mọi player (người chưa đánh -> Elo khởi điểm theo trình, 0 trận)
    con.execute("UPDATE players SET elo=?, wins=0, losses=0, played=0", (BASE_ELO,))
    for pid, b in base.items():
        if b != BASE_ELO:
            con.execute("UPDATE players SET elo=? WHERE id=?", (b, pid))
    for pid in set(list(rating) + list(stat)):
        w, l, pl = stat.get(pid, [0, 0, 0])
        con.execute(
            "UPDATE players SET elo=?, wins=?, losses=?, played=? WHERE id=?",
            (round(rating.get(pid, base.get(pid, BASE_ELO)), 1), w, l, pl, pid),
        )


PROFILE_COLS = "id,name,short,avatar,elo,wins,losses,played,source,level,host"


def profile(pid: str) -> dict | None:
    """Hồ sơ 1 người: thông tin + mọi trận đã đánh (cũ -> mới) kèm Elo trước trận, +/- Elo,
    Elo trung bình 2 đội, tỉ số, chuỗi điểm (để web tính huy hiệu), và bảng tên người liên quan."""
    con = connect()
    try:
        row = con.execute(f"SELECT {PROFILE_COLS} FROM players WHERE id=?", (pid,)).fetchone()
        if not row:
            return None
        _, _, events = _elo_replay(con)
        mine = [e for e in events if pid in e["a"] or pid in e["b"]]
        info = {}
        if mine:
            q = ",".join("?" * len(mine))
            for m in con.execute(
                f"SELECT id,played_at,ended_at,team_a_score,team_b_score,rally_sequence,duration_seconds"
                f" FROM matches WHERE id IN ({q})", [e["id"] for e in mine]
            ).fetchall():
                info[m["id"]] = m
        out, seen = [], {pid}
        for e in mine:
            m = info.get(e["id"])
            if m is None:
                continue
            team = "A" if pid in e["a"] else "B"
            mates, opps = (e["a"], e["b"]) if team == "A" else (e["b"], e["a"])
            sa, sb = m["team_a_score"], m["team_b_score"]
            seq = m["rally_sequence"] or ""
            out.append({
                "id": e["id"], "played_at": m["played_at"], "ended_at": m["ended_at"],
                "team": team, "won": e["winner"] == team,
                "partners": [x for x in mates if x != pid], "opponents": list(opps),
                "score": sa if team == "A" else sb, "opp_score": sb if team == "A" else sa,
                "elo_before": round(e["before"][pid], 1), "delta": round(e["delta"][pid], 1),
                "team_elo": round(e["ra"] if team == "A" else e["rb"], 1),
                "opp_elo": round(e["rb"] if team == "A" else e["ra"], 1),
                # chuỗi điểm theo góc nhìn người này: W = đội mình ghi, L = đối thủ ghi
                "rallies": "".join("W" if c == team else "L" for c in seq if c in "AB"),
                "duration": m["duration_seconds"],
            })
            seen.update(mates); seen.update(opps)
        people = {}
        q = ",".join("?" * len(seen))
        for x in con.execute(f"SELECT {PROFILE_COLS} FROM players WHERE id IN ({q})", list(seen)).fetchall():
            people[x["id"]] = _with_guest(x)
        return {"player": _with_guest(row), "matches": out, "people": people}
    finally:
        con.close()


def ranking() -> list[dict]:
    con = connect()
    try:
        return [_with_guest(x) for x in con.execute(
            "SELECT id,name,short,avatar,elo,wins,losses,played,source,level,host FROM players"
            " WHERE active=1 AND played>0 ORDER BY elo DESC, wins DESC, name COLLATE NOCASE"
        ).fetchall()]
    finally:
        con.close()


MAX_COURTS = 8


def empty_board() -> dict:
    return {"present": [], "courts": [{"name": "Sân 1", "slots": [None, None, None, None]}]}


# giá trị đầu = mặc định (xem web/src/lib/courts.js)
RULES = {"mode": ("fair", "even", "mix"), "late": ("near", "none")}


def list_pairs() -> list[dict]:
    """Cặp hợp/tránh. Chỉ gọi SAU khi đã kiểm mật khẩu quản trị."""
    con = connect()
    try:
        return [dict(r) for r in con.execute("SELECT a,b,kind FROM pairs ORDER BY kind,a,b")]
    finally:
        con.close()


def set_pair(a, b, kind) -> None:
    """kind: 'like' | 'avoid' | '' (bỏ)."""
    a, b = sorted((str(a or ""), str(b or "")))
    if not a or a == b:
        raise ValueError("cần 2 người khác nhau")
    if kind not in ("like", "avoid", ""):
        raise ValueError("kind phải là like, avoid hoặc rỗng")
    con = connect()
    try:
        if not kind:
            con.execute("DELETE FROM pairs WHERE a=? AND b=?", (a, b))
        else:
            if con.execute("SELECT count(*) FROM players WHERE id IN (?,?)", (a, b)).fetchone()[0] != 2:
                raise ValueError("không có người này")
            con.execute("INSERT OR REPLACE INTO pairs(a,b,kind) VALUES(?,?,?)", (a, b, kind))
        con.commit()
    finally:
        con.close()


def clean_board(b) -> dict:
    """Kiểm + chuẩn hoá bảng xếp sân. Sai cấu trúc -> ValueError (400).
    Một người chỉ được ở 1 ô trên toàn bảng; người trên sân tự tính là có mặt."""
    if not isinstance(b, dict):
        raise ValueError("board phải là object")
    present = b.get("present") or []
    courts = b.get("courts") or []
    if not isinstance(present, list) or not isinstance(courts, list):
        raise ValueError("present/courts phải là mảng")
    if not 1 <= len(courts) <= MAX_COURTS:
        raise ValueError(f"cần 1..{MAX_COURTS} sân")
    seen: set[str] = set()
    out_courts = []
    for i, c in enumerate(courts):
        if not isinstance(c, dict):
            raise ValueError("sân phải là object")
        slots = c.get("slots")
        if not isinstance(slots, list) or len(slots) != 4:
            raise ValueError("mỗi sân đúng 4 ô")
        clean = []
        for x in slots:
            if x is None or x == "":
                clean.append(None)
                continue
            pid = str(x)
            if pid in seen:
                raise ValueError(f"{pid} đang ở 2 ô cùng lúc")
            seen.add(pid)
            clean.append(pid)
        name = str(c.get("name") or f"Sân {i + 1}").strip()[:20] or f"Sân {i + 1}"
        out_courts.append({"name": name, "slots": clean})
    pres = []
    for x in present + sorted(seen):
        pid = str(x)
        if pid and pid not in pres:
            pres.append(pid)
    out = {"present": pres[:200], "courts": out_courts}
    if "plan" in b:
        out["plan"] = clean_plan(b["plan"])
    if "seen" in b:      # giờ tick có mặt / bỏ tick -> web biết ai tới trễ
        seen = b["seen"] or {}
        if not isinstance(seen, dict) or len(seen) > 300:
            raise ValueError("seen phải là object")
        out["seen"] = {}
        for pid, v in seen.items():
            if not isinstance(v, dict):
                raise ValueError("seen: mỗi người là {in,out}")
            t = {k: str(v.get(k) or "") for k in ("in", "out")}
            if any(x and _ts(x) is None for x in t.values()):
                raise ValueError("seen: giờ phải là ISO")
            out["seen"][str(pid)] = t
    if "rules" in b:     # luật "Tự xếp" của riêng ngày đó
        r = b["rules"] or {}
        if not isinstance(r, dict):
            raise ValueError("rules phải là object")
        out["rules"] = {k: r.get(k) or v[0] for k, v in RULES.items()}
        if any(out["rules"][k] not in v for k, v in RULES.items()):
            raise ValueError("rules không hợp lệ")
    if "warm" in b:      # giờ hết phông cầu, "" = không phông
        out["warm"] = str(b["warm"] or "")
        if out["warm"] and _ts(out["warm"]) is None:
            raise ValueError("warm: giờ phải là ISO")
    return out


def clean_plan(p) -> dict:
    """Sân đã đặt cho ngày đó (host tự nhập): số sân, giờ, ghi chú. courts 0 = chưa đặt."""
    if p is None:
        p = {}
    if not isinstance(p, dict):
        raise ValueError("plan phải là object")
    n = p.get("courts") or 0
    if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= MAX_COURTS:
        raise ValueError(f"plan.courts phải từ 0 tới {MAX_COURTS}")
    return {"courts": n, "time": str(p.get("time") or "").strip()[:20],
            "note": str(p.get("note") or "").strip()[:60]}


def boards_summary(start: str, days: int) -> list[dict]:
    """Lịch: mỗi ngày từ `start` -> số sân đã đặt, giờ, ghi chú, số người. Ngày chưa có bảng = 0."""
    import json
    from datetime import date, timedelta
    d0 = date.fromisoformat(start)
    all_days = [(d0 + timedelta(days=i)).isoformat() for i in range(days)]
    con = connect()
    try:
        rows = {r["day"]: json.loads(r["data"]) for r in con.execute(
            "SELECT day,data FROM boards WHERE day BETWEEN ? AND ?", (all_days[0], all_days[-1]))}
    finally:
        con.close()
    out = []
    for d in all_days:
        b = rows.get(d) or {}
        out.append({"date": d, "people": len(b.get("present") or []), **clean_plan(b.get("plan"))})
    return out


def get_board(day: str) -> dict:
    import json
    con = connect()
    try:
        row = con.execute("SELECT data,rev,updated_at FROM boards WHERE day=?", (day,)).fetchone()
    finally:
        con.close()
    if row is None:
        return {"date": day, "rev": 0, "updated_at": None, "board": empty_board()}
    return {"date": day, "rev": row["rev"], "updated_at": row["updated_at"],
            "board": json.loads(row["data"])}


def save_board(day: str, rev: int, board) -> tuple[bool, dict]:
    """Ghi nếu rev khớp bản trên server. Trả (ok, bản hiện tại sau khi xử lý).
    Lệch rev -> (False, bản server) để client tự gộp, không đè mất của nhau."""
    import json
    clean = clean_board(board)
    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        row = con.execute("SELECT rev,data FROM boards WHERE day=?", (day,)).fetchone()
        cur = row["rev"] if row else 0
        old = json.loads(row["data"]) if row else {}
        for k in ("plan", "seen", "rules", "warm"):           # web bản cũ không biết -> đừng làm mất
            if k not in clean and old.get(k):
                clean[k] = old[k]
        if int(rev) != cur:
            con.rollback()
            return False, get_board(day)
        con.execute(
            "INSERT INTO boards(day,data,rev,updated_at) VALUES(?,?,?,datetime('now'))"
            " ON CONFLICT(day) DO UPDATE SET data=excluded.data, rev=excluded.rev,"
            " updated_at=excluded.updated_at",
            (day, json.dumps(clean, ensure_ascii=False), cur + 1),
        )
        con.commit()
    finally:
        con.close()
    return True, get_board(day)


ROUND_DUP_SECONDS = 120        # 2 máy cùng bấm "Xong trận" một sân
ROUND_LINK_SECONDS = 45 * 60   # host bấm "Xong trận" muộn tối đa bấy nhiêu so với app


def _ts(s: str):
    """ISO giờ VN không offset -> datetime (bỏ phần lẻ giây). Hỏng/rỗng -> None."""
    from datetime import datetime
    try:
        return datetime.strptime(str(s or "")[:19], "%Y-%m-%dT%H:%M:%S")
    except ValueError:
        return None


def save_round(r) -> str:
    """Ghi/sửa/xoá (deleted=true) một lượt đấu từ tab Xếp sân. Idempotent theo id.
    Trả id đang giữ lượt này (khác id gửi lên nếu máy khác vừa ghi đúng lượt đó)."""
    if not isinstance(r, dict):
        raise ValueError("round phải là object")
    rid, day = str(r.get("id") or "").strip(), str(r.get("day") or "").strip()
    if not rid or len(rid) > 64:
        raise ValueError("round cần 'id'")
    if len(day) != 10 or _ts(day + "T00:00:00") is None:
        raise ValueError("day phải dạng YYYY-MM-DD")
    a, b = r.get("team_a"), r.get("team_b")
    if not (isinstance(a, list) and isinstance(b, list) and len(a) == len(b) == 2):
        raise ValueError("mỗi đội đúng 2 người")
    four = [str(x or "").strip() for x in a + b]
    if not all(four) or len(set(four)) != 4:
        raise ValueError("cần 4 người khác nhau")
    end = _ts(r.get("ended_at"))
    if end is None:
        raise ValueError("ended_at phải là ISO")
    winner = str(r.get("winner") or "")
    if winner not in ("", "A", "B"):
        raise ValueError("winner phải là A, B hoặc trống")
    deleted = 1 if r.get("deleted") else 0

    con = connect()
    try:
        con.execute("BEGIN IMMEDIATE")
        if con.execute("SELECT 1 FROM rounds WHERE id=?", (rid,)).fetchone():
            # thành phần + giờ là bất biến; chỉ sửa được người thắng và xoá
            con.execute("UPDATE rounds SET winner=?, deleted=MAX(deleted,?) WHERE id=?",
                        (winner, deleted, rid))
        else:
            for o in con.execute("SELECT * FROM rounds WHERE day=? AND deleted=0", (day,)).fetchall():
                same = {o["a1"], o["a2"]} == set(four[:2]) and {o["b1"], o["b2"]} == set(four[2:])
                if same and abs((_ts(o["ended_at"]) - end).total_seconds()) <= ROUND_DUP_SECONDS:
                    if winner and not deleted:
                        con.execute("UPDATE rounds SET winner=? WHERE id=?", (winner, o["id"]))
                    con.commit()
                    return o["id"]
            con.execute(
                "INSERT INTO rounds(id,day,court,a1,a2,b1,b2,ended_at,winner,deleted)"
                " VALUES(?,?,?,?,?,?,?,?,?,?)",
                (rid, day, str(r.get("court") or "").strip()[:20], *four,
                 end.strftime("%Y-%m-%dT%H:%M:%S"), winner, deleted))
        con.commit()
        return rid
    finally:
        con.close()


def day_history(con: sqlite3.Connection, day: str) -> list[dict]:
    """Mọi trận trong ngày, cũ -> mới, từ HAI nguồn:
      - 'app'   : trận đếm điểm (matches) — có tỉ số
      - 'court' : lượt bấm "Xong trận" ở tab Xếp sân (rounds)
    Lượt sân trùng với trận app thì chỉ giữ trận app (round_id trỏ về lượt sân).
    Trùng = đúng 4 người đó, và là lần "Xong trận" đầu tiên của họ sau khi trận app
    bắt đầu. Ghép lúc đọc nên app sync muộn bao lâu cũng đúng."""
    teams: dict[str, dict[str, list[str]]] = {}
    for x in con.execute("SELECT mp.match_id, mp.player_id, mp.team FROM match_players mp"
                         " JOIN matches m ON m.id=mp.match_id WHERE substr(m.played_at,1,10)=?"
                         " ORDER BY mp.rowid", (day,)):
        teams.setdefault(x["match_id"], {"A": [], "B": []})[x["team"]].append(x["player_id"])
    rounds = [{"id": x["id"], "source": "court", "court": x["court"], "round_id": x["id"],
               "team_a": [x["a1"], x["a2"]], "team_b": [x["b1"], x["b2"]], "winner": x["winner"],
               "started_at": "", "ended_at": x["ended_at"]}
              for x in con.execute("SELECT * FROM rounds WHERE day=? AND deleted=0"
                                   " ORDER BY ended_at, id", (day,))]
    out, linked = [], set()
    for m in con.execute("SELECT * FROM matches WHERE substr(played_at,1,10)=?"
                         " ORDER BY played_at, id", (day,)).fetchall():
        t = teams.get(m["id"], {"A": [], "B": []})
        e = {"id": m["id"], "source": "app", "court": "", "round_id": "",
             "team_a": t["A"], "team_b": t["B"], "winner": m["winner"],
             "score_a": m["team_a_score"], "score_b": m["team_b_score"],
             "started_at": m["played_at"], "ended_at": m["ended_at"] or m["played_at"]}
        start, end, four = _ts(m["played_at"]), _ts(e["ended_at"]), set(t["A"] + t["B"])
        for r in rounds:
            if start is None or end is None or set(r["team_a"] + r["team_b"]) != four:
                continue
            tap = _ts(r["ended_at"])
            if tap < start:
                continue
            if (tap - end).total_seconds() <= ROUND_LINK_SECONDS:
                linked.add(r["id"])
                e["round_id"], e["court"] = r["id"], r["court"]
            break   # chỉ xét lần bấm ĐẦU TIÊN sau khi trận bắt đầu
        out.append(e)
    out += [r for r in rounds if r["id"] not in linked]
    out.sort(key=lambda e: (str(e["ended_at"])[:19], e["id"]))
    return out


def pickup_by_date(day: str) -> dict:
    """Cho một NGÀY (YYYY-MM-DD, giờ VN): mỗi người active + số trận đã đánh trong
    ngày + lần cuối vào sân + Elo, kèm lịch sử trận trong ngày (day_history). Phone
    gửi played_at dạng ISO giờ local không offset, nên 10 ký tự đầu chính là ngày VN.
    Xếp: ít trận nhất trước, cùng số trận thì ai nghỉ lâu hơn trước."""
    day = (day or "").strip()[:10]
    con = connect()
    try:
        players = con.execute(
            "SELECT id,name,short,avatar,elo,source,level,host,active FROM players"
            " ORDER BY name COLLATE NOCASE"
        ).fetchall()
        history = day_history(con, day)
        counts: dict[str, dict] = {}
        for h in history:
            for pid in h["team_a"] + h["team_b"]:
                c = counts.setdefault(pid, {"played": 0, "last": "", "end": ""})
                c["played"] += 1
                c["last"] = max(c["last"], h["started_at"] or h["ended_at"])
                # giờ RỜI sân gần nhất (không có ended_at thì lấy giờ vào sân)
                c["end"] = max(c["end"], h["ended_at"])
        out = []
        for p in players:
            if not p["active"]:
                continue
            c = counts.get(p["id"], {"played": 0, "last": "", "end": ""})
            out.append({
                "id": p["id"], "name": p["name"], "short": p["short"], "avatar": p["avatar"],
                "elo": p["elo"], "guest": p["source"] == GUEST_SOURCE, "level": p["level"], "host": bool(p["host"]),
                "played": c["played"], "last_played": c["last"], "last_ended": c["end"],
            })
        out.sort(key=lambda x: (x["played"], x["last_played"] or "", x["name"].lower()))
        # tên cho mọi người có trong lịch sử, kể cả người đã bị ẩn khỏi danh bạ
        names = {p["id"]: p["short"] or p["name"] for p in players if p["id"] in counts}
        return {"date": day, "matches": len(history), "pickup": out, "history": history, "names": names}
    finally:
        con.close()


def pickup(session_id: str) -> list[dict]:
    """Cho một buổi: mỗi người active kèm số trận đã đánh trong buổi + lần cuối vào sân.
    Xếp để host chọn người tiếp theo: ít trận nhất trước, rồi nghỉ lâu nhất trước."""
    con = connect()
    try:
        players = con.execute(
            "SELECT id,name,short,avatar FROM players WHERE active=1 ORDER BY name COLLATE NOCASE"
        ).fetchall()
        counts: dict[str, dict] = {}
        rows = con.execute(
            "SELECT mp.player_id AS pid, m.played_at AS t FROM match_players mp"
            " JOIN matches m ON m.id=mp.match_id WHERE m.session_id=?",
            (session_id,),
        ).fetchall()
        for row in rows:
            c = counts.setdefault(row["pid"], {"played": 0, "last": ""})
            c["played"] += 1
            if (row["t"] or "") > c["last"]:
                c["last"] = row["t"] or ""
        out = []
        for p in players:
            c = counts.get(p["id"], {"played": 0, "last": ""})
            out.append({
                "id": p["id"], "name": p["name"], "short": p["short"],
                "avatar": p["avatar"], "played": c["played"], "last_played": c["last"],
            })
        # ít trận nhất trước; cùng số trận thì ai vào sân lâu rồi (last nhỏ) trước
        out.sort(key=lambda x: (x["played"], x["last_played"] or ""))
        return out
    finally:
        con.close()

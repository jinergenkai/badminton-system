// Logic xếp sân — hàm thuần, không đụng React (test được bằng node).
//
// Bảng 1 ngày: { present:[id], courts:[{ name, slots:[đỏ1, đỏ2, xanh1, xanh2] }] }
// Đỏ = đội A, Xanh = đội B — cùng quy ước band/phone (log AABB…).

/**
 * Chia 4 người thành 2 cặp cân Elo nhất. Có 3 cách chia; chọn cách lệch tổng Elo ít
 * nhất (hoà thì giữ thứ tự gốc). Trả { red:[p,p], blue:[p,p], diff }.
 * Đỏ = đội A, Xanh = đội B — cùng quy ước với band/phone (log AABB…).
 */
export function balancePairs(four) {
  if (!four || four.length !== 4) return null;
  const e = (p) => Number(p.elo) || 1000;
  const [a, b, c, d] = four;
  const splits = [[[a, b], [c, d]], [[a, c], [b, d]], [[a, d], [b, c]]];
  let best = null;
  for (const [x, y] of splits) {
    const diff = Math.abs(e(x[0]) + e(x[1]) - e(y[0]) - e(y[1]));
    if (!best || diff < best.diff - 1e-9) best = { red: x, blue: y, diff };
  }
  return best;
}


export const RED = [0, 1];
export const BLUE = [2, 3];
export const MAX_COURTS = 8;

export const emptyCourt = (i) => ({ name: `Sân ${i + 1}`, slots: [null, null, null, null] });
export const emptyBoard = () => ({ present: [], courts: [emptyCourt(0)] });

/** played_at / ended_at là giờ VN không offset -> ms. Rỗng/hỏng -> null. */
export function vnTime(s) {
  if (!s) return null;
  const t = Date.parse(String(s).slice(0, 19) + "+07:00");
  return Number.isNaN(t) ? null : t;
}

/** Phút đã chờ kể từ lần rời sân gần nhất. Chưa đánh trận nào hôm nay -> Infinity. */
export function waitMinutes(p, nowMs = Date.now()) {
  const t = vnTime(p.last_ended || p.last_played);
  if (t == null) return Infinity;
  return Math.max(0, Math.round((nowMs - t) / 60000));
}

/**
 * Thứ tự ưu tiên vào sân: chờ lâu nhất trước (chưa đánh = chờ vô hạn), rồi ít trận
 * hơn, rồi tên. Elo không dùng để CHỌN ai vào — chỉ để CHIA cặp cho cân.
 */
export function byPriority(list, nowMs = Date.now()) {
  return list
    .map((p) => ({ p, w: waitMinutes(p, nowMs) }))
    .sort((a, b) => (b.w - a.w) || ((a.p.played || 0) - (b.p.played || 0)) || String(a.p.name).localeCompare(String(b.p.name), "vi"))
    .map((x) => x.p);
}

/** id đang đứng trên bất kỳ sân nào. */
export function onCourtIds(board) {
  const s = new Set();
  for (const c of board.courts) for (const id of c.slots) if (id) s.add(id);
  return s;
}

/** Sân nào đang giữ id (index) hoặc -1. */
export function courtOf(board, id) {
  return board.courts.findIndex((c) => c.slots.includes(id));
}

/** Gỡ id khỏi mọi ô (bất biến: trả board mới). */
export function removeEverywhere(board, id) {
  return { ...board, courts: board.courts.map((c) => ({ ...c, slots: c.slots.map((x) => (x === id ? null : x)) })) };
}

/**
 * Đặt id vào ô [ci, si]. Người đó đang ở chỗ khác thì được dời qua (không bao giờ ở
 * 2 ô). Ô đích đang có người thì người cũ bị đẩy ra khay.
 */
export function place(board, ci, si, id) {
  const b = removeEverywhere(board, id);
  const courts = b.courts.map((c, i) => (i === ci ? { ...c, slots: c.slots.map((x, j) => (j === si ? id : x)) } : c));
  const present = b.present.includes(id) ? b.present : [...b.present, id];
  return { ...b, courts, present };
}

/**
 * Kéo-thả: thả id vào ô [ci, si].
 *  - Kéo từ một ô khác sang ô đang có người -> ĐỔI CHỖ hai người.
 *  - Kéo từ khay vào ô đang có người -> người cũ về khay.
 *  - Thả vào chính ô của mình -> không đổi gì.
 */
export function moveTo(board, ci, si, id) {
  const target = board.courts[ci]?.slots[si];
  if (target === undefined || target === id) return board;
  const fromCi = courtOf(board, id);
  if (target && fromCi >= 0) {
    const fromSi = board.courts[fromCi].slots.indexOf(id);
    const courts = board.courts.map((c, i) => ({
      ...c,
      slots: c.slots.map((x, j) => {
        if (i === ci && j === si) return id;
        if (i === fromCi && j === fromSi) return target;
        return x;
      }),
    }));
    return { ...board, courts };
  }
  return place(board, ci, si, id);
}

/** Ô trống đầu tiên của sân, ưu tiên ô [pref] nếu trống. -1 nếu đầy. */
export function firstEmpty(court, pref = -1) {
  if (pref >= 0 && !court.slots[pref]) return pref;
  return court.slots.findIndex((x) => !x);
}

// ---------- tự xếp: tránh lặp người / lặp cặp ----------
const POOL = 8;          // chỉ xét 8 người ưu tiên nhất
const MUST = 2;          // 2 người chờ lâu nhất LUÔN được vào -> không ai bị bỏ qua 2 lần liền
const JUMP_COST = 5;     // giá cho mỗi suất "chen" (bỏ qua người chờ lâu hơn)
const PLAYED_COST = 4;   // ... và cho mỗi trận người chen nhiều hơn người bị bỏ qua
const MET_COST = 2;      // hai người đã ở chung sân k lần -> k² × giá
const PARTNER_COST = 10; // đã là đồng đội k lần
const OPP_COST = 3;      // đã là đối thủ k lần
const ELO_PER_POINT = 20; // lệch 20 Elo = 1 điểm

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Đếm đồng đội / đối thủ từ lịch sử [{team_a:[..], team_b:[..]}]. */
export function pairCounts(history = []) {
  const partner = new Map(), opp = new Map();
  const inc = (m, a, b) => { const k = pairKey(a, b); m.set(k, (m.get(k) || 0) + 1); };
  for (const { team_a: A = [], team_b: B = [] } of history) {
    for (const t of [A, B]) if (t.length === 2) inc(partner, t[0], t[1]);
    for (const x of A) for (const y of B) inc(opp, x, y);
  }
  return {
    partner: (a, b) => partner.get(pairKey(a, b)) || 0,
    opp: (a, b) => opp.get(pairKey(a, b)) || 0,
    met: (a, b) => (partner.get(pairKey(a, b)) || 0) + (opp.get(pairKey(a, b)) || 0),
  };
}

/** Khoá của một cách xếp, không phân biệt trên/dưới hay Đỏ/Xanh. */
export function lineupKey(slots) {
  return [pairKey(slots[0], slots[1]), pairKey(slots[2], slots[3])].sort().join(" v ");
}

function combos(arr, k) {
  if (k === 0) return [[]];
  return arr.flatMap((x, i) => combos(arr.slice(i + 1), k - 1).map((r) => [x, ...r]));
}
const perms = (arr) => (arr.length <= 1 ? [arr]
  : arr.flatMap((x, i) => perms([...arr.slice(0, i), ...arr.slice(i + 1)]).map((r) => [x, ...r])));

/**
 * Tự xếp sân ci từ khay (người có mặt, chưa ở sân nào). Hai bước tách rời:
 *  1. CHỌN ai vào: chờ lâu nhất trước; có thể đổi vài suất để khỏi lặp lại đúng nhóm cũ.
 *     Elo không tham gia bước này.
 *  2. CHIA cặp: ít lặp đồng đội/đối thủ + lệch Elo ít nhất.
 * Sân đã có vài người thì giữ nguyên họ, chỉ lấp ô trống. Thiếu người thì lấp được bao
 * nhiêu hay bấy nhiêu. avoid = Set các lineupKey đã đưa ra (nút "Xếp lại") -> lấy cách kế tiếp.
 */
export function autoFill(board, ci, people, nowMs = Date.now(), { history = [], avoid = null } = {}) {
  const busy = onCourtIds(board);
  const tray = byPriority(people.filter((p) => board.present.includes(p.id) && !busy.has(p.id)), nowMs);
  const court = board.courts[ci];
  const empties = court.slots.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
  if (!empties.length || !tray.length) return board;
  const withSlots = (slots) => ({ ...board, courts: board.courts.map((c, i) => (i === ci ? { ...c, slots } : c)) });
  const fill = (ps) => { const s = court.slots.slice(); empties.forEach((si, k) => { if (ps[k]) s[si] = ps[k].id; }); return s; };
  const need = empties.length;
  if (tray.length < need) return withSlots(fill(tray));

  const n = pairCounts(history);
  const elo = new Map(people.map((p) => [p.id, Number(p.elo) || 1000]));
  const e = (id) => elo.get(id) ?? 1000;
  const must = tray.slice(0, Math.min(MUST, need));
  const pool = tray.slice(must.length, POOL);
  const fixed = court.slots.filter(Boolean);

  const splitCost = ([a, b, c, d]) => PARTNER_COST * (n.partner(a, b) + n.partner(c, d))
    + OPP_COST * (n.opp(a, c) + n.opp(a, d) + n.opp(b, c) + n.opp(b, d))
    + Math.abs(e(a) + e(b) - e(c) - e(d)) / ELO_PER_POINT;

  const options = combos(pool, need - must.length).map((rest) => {
    const pick = [...must, ...rest];
    const skipped = tray.slice(0, need).filter((p) => !pick.includes(p));
    const jumped = pick.filter((p) => tray.indexOf(p) >= need);
    let cost = JUMP_COST * jumped.length;
    jumped.forEach((p, i) => { cost += PLAYED_COST * Math.max(0, (p.played || 0) - (skipped[i].played || 0)); });
    const ids = [...fixed, ...pick.map((p) => p.id)];
    for (const [a, b] of combos(ids, 2)) cost += MET_COST * n.met(a, b) ** 2;
    return { pick, cost };
  }).sort((x, y) => x.cost - y.cost); // sort ổn định: hoà thì giữ thứ tự ưu tiên

  let first = null;
  for (const { pick } of options) {
    const seen = new Set();
    const lineups = perms(pick).map(fill)
      .filter((s) => { const k = lineupKey(s); return !seen.has(k) && seen.add(k); })
      .map((s) => ({ s, c: splitCost(s) })).sort((x, y) => x.c - y.c);
    first ??= lineups[0].s;
    const ok = lineups.find(({ s }) => !avoid?.has(lineupKey(s)));
    if (ok) return withSlots(ok.s);
  }
  return withSlots(first); // đã đi hết mọi cách -> quay lại cách tốt nhất
}

/** "Xếp lại": trả 4 người về khay rồi lấy cách xếp kế tiếp chưa đưa ra. */
export function reshuffle(board, ci, people, nowMs, { history = [], avoid = new Set() } = {}) {
  return autoFill(clearCourt(board, ci), ci, people, nowMs, { history, avoid });
}

// ---------- lịch sử lượt đấu ----------
/** Giờ VN dạng ISO không offset — cùng kiểu played_at/ended_at của phone. */
export const vnIso = (ms = Date.now()) => new Date(ms + 7 * 3600e3).toISOString().slice(0, 19);

/** Lượt đấu từ sân đang đủ 4 người, hoặc null nếu thiếu người. */
export function makeRound(board, ci, day, id, nowMs = Date.now()) {
  const c = board.courts[ci];
  if (!c || !c.slots.every(Boolean)) return null;
  return { id, day, court: c.name, team_a: c.slots.slice(0, 2), team_b: c.slots.slice(2, 4), ended_at: vnIso(nowMs), winner: "" };
}

/**
 * Gộp dữ liệu ngày từ server với các lượt CHƯA gửi được (pending) để số trận / giờ chờ
 * đổi ngay khi bấm, kể cả lúc mất mạng. Trả { history, matches, pickup } đã gộp.
 * Lượt đã ghép với trận app (round_id) thì kết quả theo app, không bị pending đè.
 */
export function mergeRounds(counts, pending = []) {
  const delta = new Map(); // id -> chênh số trận so với server
  const bump = (r, d) => [...r.team_a, ...r.team_b].forEach((id) => delta.set(id, (delta.get(id) || 0) + d));
  let history = (counts.history || []).slice();
  for (const r of pending) {
    const i = history.findIndex((h) => h.round_id === r.id);
    if (i >= 0 && history[i].source !== "court") continue;
    if (r.deleted) {
      if (i >= 0) { history.splice(i, 1); bump(r, -1); }
    } else if (i >= 0) history[i] = { ...history[i], winner: r.winner };
    else { history.push({ ...r, source: "court", round_id: r.id, started_at: "" }); bump(r, 1); }
  }
  history = history.sort((a, b) => String(a.ended_at).localeCompare(String(b.ended_at)));
  const end = new Map();
  for (const h of history) for (const id of [...h.team_a, ...h.team_b]) if (String(h.ended_at) > (end.get(id) || "")) end.set(id, String(h.ended_at));
  const pickup = (counts.pickup || []).map((p) => {
    if (!delta.has(p.id)) return p;
    const last = end.get(p.id) || "";
    return { ...p, played: Math.max(0, (p.played || 0) + delta.get(p.id)), last_ended: last, last_played: last };
  });
  return { history, pickup, matches: (counts.matches || 0) + history.length - (counts.history || []).length };
}

/** Kết thúc trận trên sân ci: 4 người về khay (vẫn có mặt). */
export function clearCourt(board, ci) {
  return { ...board, courts: board.courts.map((c, i) => (i === ci ? { ...c, slots: [null, null, null, null] } : c)) };
}

export function addCourt(board) {
  if (board.courts.length >= MAX_COURTS) return board;
  return { ...board, courts: [...board.courts, emptyCourt(board.courts.length)] };
}

/** Xoá sân ci (người trên đó về khay). Luôn chừa ít nhất 1 sân. */
export function removeCourt(board, ci) {
  if (board.courts.length <= 1) return board;
  const courts = board.courts.filter((_, i) => i !== ci).map((c, i) => ({ ...c, name: /^Sân \d+$/.test(c.name) ? `Sân ${i + 1}` : c.name }));
  return { ...board, courts };
}

/** Bật/tắt có mặt. Tắt thì gỡ luôn khỏi sân. */
export function togglePresent(board, id) {
  if (board.present.includes(id)) {
    const b = removeEverywhere(board, id);
    return { ...b, present: b.present.filter((x) => x !== id) };
  }
  return { ...board, present: [...board.present, id] };
}

/** "chờ 25'" / "chờ 1h05" / "chưa đánh". */
export function waitLabel(p, nowMs = Date.now()) {
  const w = waitMinutes(p, nowMs);
  if (w === Infinity) return "chưa đánh";
  if (w < 60) return `chờ ${w}'`;
  return `chờ ${Math.floor(w / 60)}h${String(w % 60).padStart(2, "0")}`;
}

/** Ngày YYYY-MM-DD cộng n ngày (không phụ thuộc múi giờ máy). */
export function shiftDay(day, n) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const DOW = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
/** "T2 · 23/11" */
export function dayLabel(day) {
  const d = new Date(day + "T00:00:00Z");
  return `${DOW[d.getUTCDay()]} · ${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

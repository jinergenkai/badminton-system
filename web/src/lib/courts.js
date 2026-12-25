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

// ---------- thứ tự ưu tiên vào sân ----------
const MIN = 60e3;
const REST_GAP = 5 * MIN;    // vào lại sân trong chừng này kể từ lúc rời = đánh liền, chưa nghỉ
const USUAL_GAME = 15 * MIN; // không biết giờ bắt đầu thì coi trận dài chừng này
const LONG_GAME = 25 * MIN;
const REJOIN = 10 * MIN;     // bỏ tick rồi tick lại trong chừng này = bấm nhầm, không tính là mới tới

/** Luật "Tự xếp" theo ngày: board.rules = {mode, late}. Thiếu = DEFAULT_RULES. */
export const DEFAULT_RULES = { mode: "fair", late: "near" };
export const rulesOf = (board) => ({ ...DEFAULT_RULES, ...board?.rules });
/** Người tới trễ được đánh bù tới khi còn kém mức chung chừng này trận. */
const LATE_GAP = { near: 1, none: Infinity };

/** Số giả ngẫu nhiên nhưng cố định trong ngày: hoà hết thì bốc thăm, không theo ABC. */
function lot(id, salt) {
  let h = 2166136261;
  for (const ch of `${salt}|${id}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return (h ^ (h >>> 13)) >>> 0;
}

/** Lịch sử -> [{start, end, ids}] cũ→mới. Trận ghi ở sân không có giờ bắt đầu: lấy lúc trận trước CÙNG SÂN kết thúc. */
function timeline(history) {
  const lastOn = new Map();
  return history.map((h) => ({ h, end: vnTime(h.ended_at) })).filter((x) => x.end != null).sort((a, b) => a.end - b.end)
    .map(({ h, end }) => {
      const prev = h.court ? lastOn.get(h.court) : undefined;
      if (h.court) lastOn.set(h.court, end);
      const start = vnTime(h.started_at) ?? (prev != null && end - prev <= LONG_GAME ? prev : end - USUAL_GAME);
      return { start, end, ids: [...h.team_a, ...h.team_b] };
    });
}

/**
 * Xếp hạng người đang chờ. Trả [{p, games, streak, wait}] — ai đứng trước được gọi trước:
 *  1. ÍT TRẬN hơn trước. `games` = số trận đã đánh, cộng thêm:
 *     - tới trễ: tối đa LATE_GAP trận -> được đánh bù gần bằng mọi người chứ không vượt lên
 *       (luật "không bù": tính như đã đánh đủ mức trung bình lúc tới);
 *     - đánh liền từ 2 trận: +1 cho mỗi trận liền từ trận thứ 2 -> nhường người đã nghỉ.
 *  2. Bằng nhau: ai CHỜ LÂU hơn, tính từ lúc kết thúc trận gần nhất của họ. Chưa đánh thì
 *     tính từ lúc tới; ai tới trước trận đầu tiên (kể cả lúc phông cầu) đều coi như tới cùng lúc.
 *  3. Vẫn bằng: bốc thăm theo ngày.
 * seen = board.seen: { id: {in, out} } giờ tick có mặt. Thiếu -> coi như có mặt từ đầu.
 */
export function rankWaiting(list, nowMs = Date.now(), { history = [], seen = {}, present = null, salt = "", late: lateRule = "near" } = {}) {
  const tl = timeline(history);
  const opened = tl.length ? Math.min(...tl.map((x) => x.start)) : nowMs;
  const inAt = (id) => Math.max(opened, vnTime(seen[id]?.in) ?? opened);
  const before = (id, t) => tl.reduce((n, x) => n + (x.end <= t && x.ids.includes(id) ? 1 : 0), 0);
  const crowd = present || list.map((p) => p.id);
  return list.map((p) => {
    const mine = tl.filter((x) => x.ids.includes(p.id));
    const came = inAt(p.id);
    let late = 0;
    if (came > opened) {
      const others = crowd.filter((id) => id !== p.id && inAt(id) < came);
      const avg = others.length ? others.reduce((n, id) => n + before(id, came), 0) / others.length : 0;
      late = Math.min(LATE_GAP[lateRule], Math.max(0, avg - before(p.id, came)));
    }
    let streak = 0;
    for (let k = mine.length - 1, next = nowMs; k >= 0 && next - mine[k].end <= REST_GAP; k--) { streak++; next = mine[k].start; }
    const left = mine.length ? mine[mine.length - 1].end : vnTime(p.last_ended || p.last_played);
    const since = Math.max(left ?? -Infinity, left == null || came > opened ? came : -Infinity);
    return { p, streak, games: (p.played || 0) + late + Math.max(0, streak - 1), wait: Math.max(0, nowMs - since) };
  }).sort((a, b) => (a.games - b.games) || (b.wait - a.wait) || (lot(a.p.id, salt) - lot(b.p.id, salt)));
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
const MUST = 2;          // 2 người đầu hàng chờ LUÔN được vào -> không ai bị bỏ qua 2 lần liền
const JUMP_COST = 5;     // giá cho mỗi suất "chen" (bỏ qua người chờ lâu hơn)
const PLAYED_COST = 4;   // ... và cho mỗi trận người chen nhiều hơn người bị bỏ qua
const TIRED_COST = 4;    // chọn người đang đánh liền: giá cho mỗi trận liền từ trận thứ 2
// Kiểu buổi. met: hai người đã ở chung sân k lần -> k² × giá · partner/opp: đã là đồng đội /
// đối thủ k lần · elo: lệch bấy nhiêu Elo = 1 điểm · pickElo: có xét độ cân khi CHỌN người.
// Kiểu nào cũng giữ rankWaiting + MUST -> số trận vẫn đều, chỉ khác cách ghép.
const MODES = {
  fair: { met: 2, partner: 10, opp: 3, elo: 20, pickElo: false },
  even: { met: 1, partner: 4, opp: 1, elo: 8, pickElo: true },
  mix: { met: 5, partner: 16, opp: 6, elo: 60, pickElo: false },
};
const LIKE_BONUS = 12;   // cặp "hợp": được ghép chung đội trước, lặp vài lần thì vẫn đổi
const AVOID_COST = 1000; // cặp "tránh": chỉ chung đội khi không còn cách nào khác

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** [{a, b, kind:"like"|"avoid"}] -> tra nhanh. Chỉ trang quản trị có danh sách này. */
export function pairRules(list = []) {
  const m = new Map(list.map((x) => [pairKey(x.a, x.b), x.kind]));
  return (a, b) => m.get(pairKey(a, b)) || "";
}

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

/** Người có mặt, chưa ở sân nào, theo thứ tự rankWaiting. */
export function waitingOrder(board, people, nowMs, { history = [], salt = "" } = {}) {
  const busy = onCourtIds(board);
  return rankWaiting(people.filter((p) => board.present.includes(p.id) && !busy.has(p.id)), nowMs,
    { history, salt, seen: board.seen, present: board.present, late: rulesOf(board).late });
}

/**
 * Hàng chờ để HIỂN THỊ: 4 người đầu đúng là 4 người "Tự xếp" sẽ gọi vào một sân trống
 * (có thể khác thứ tự thuần một chút vì tránh lặp nhóm), sau đó là những người còn lại.
 */
export function callOrder(board, people, nowMs, opts = {}) {
  const order = waitingOrder(board, people, nowMs, opts);
  if (order.length <= 4) return order;
  const ghost = { ...board, courts: [...board.courts, emptyCourt(board.courts.length)] };
  const next = new Set(autoFill(ghost, board.courts.length, people, nowMs, opts).courts[board.courts.length].slots);
  return [...order.filter((x) => next.has(x.p.id)), ...order.filter((x) => !next.has(x.p.id))];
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
 *  1. CHỌN ai vào: theo rankWaiting; có thể đổi vài suất để khỏi lặp lại đúng nhóm cũ.
 *     Elo không tham gia bước này.
 *     (trừ kiểu "cân kèo": chọn luôn nhóm chia được hai đội ngang nhau).
 *  2. CHIA cặp: ít lặp đồng đội/đối thủ + lệch Elo ít nhất, nặng nhẹ theo board.rules.mode.
 * pairs = pairRules(...): cặp "tránh" không bao giờ chung đội nếu còn cách khác.
 * Sân đã có vài người thì giữ nguyên họ, chỉ lấp ô trống. Thiếu người thì lấp được bao
 * nhiêu hay bấy nhiêu. avoid = Set các lineupKey đã đưa ra (nút "Xếp lại") -> lấy cách kế tiếp.
 */
export function autoFill(board, ci, people, nowMs = Date.now(), { history = [], avoid = null, salt = "", pairs = () => "" } = {}) {
  const W = MODES[rulesOf(board).mode] || MODES.fair;
  const ranked = waitingOrder(board, people, nowMs, { history, salt });
  const tray = ranked.map((x) => x.p);
  const info = new Map(ranked.map((x) => [x.p.id, x]));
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

  const eloCost = ([a, b, c, d]) => Math.abs(e(a) + e(b) - e(c) - e(d)) / W.elo;
  const clashes = ([a, b, c, d]) => (pairs(a, b) === "avoid") + (pairs(c, d) === "avoid");
  const splitCost = (s) => W.partner * (n.partner(s[0], s[1]) + n.partner(s[2], s[3]))
    + W.opp * (n.opp(s[0], s[2]) + n.opp(s[0], s[3]) + n.opp(s[1], s[2]) + n.opp(s[1], s[3]))
    + eloCost(s) + AVOID_COST * clashes(s)
    - LIKE_BONUS * ((pairs(s[0], s[1]) === "like") + (pairs(s[2], s[3]) === "like"));

  const options = combos(pool, need - must.length).map((rest) => {
    const pick = [...must, ...rest];
    const skipped = tray.slice(0, need).filter((p) => !pick.includes(p));
    const jumped = pick.filter((p) => tray.indexOf(p) >= need);
    let cost = JUMP_COST * jumped.length;
    jumped.forEach((p, i) => { cost += PLAYED_COST * Math.max(0, info.get(p.id).games - info.get(skipped[i].id).games); });
    for (const p of pick) cost += TIRED_COST * Math.max(0, info.get(p.id).streak - 1);
    const ids = [...fixed, ...pick.map((p) => p.id)];
    for (const [a, b] of combos(ids, 2)) cost += W.met * n.met(a, b) ** 2;
    const seen = new Set();
    const lineups = perms(pick).map(fill)
      .filter((s) => { const k = lineupKey(s); return !seen.has(k) && seen.add(k); })
      .map((s) => ({ s, c: splitCost(s) })).sort((x, y) => x.c - y.c);
    if (W.pickElo) cost += Math.min(...lineups.map(({ s }) => eloCost(s)));
    return { lineups, cost };
  }).sort((x, y) => x.cost - y.cost); // sort ổn định: hoà thì giữ thứ tự ưu tiên

  // còn cách nào không đụng cặp "tránh" thì chỉ đi trong các cách đó (kể cả khi "Xếp lại")
  const all = options.flatMap((o) => o.lineups.map((x) => x.s));
  const clean = all.filter((s) => !clashes(s));
  const list = clean.length ? clean : all;
  return withSlots(list.find((s) => !avoid?.has(lineupKey(s))) || list[0]); // đi hết -> quay lại cách tốt nhất
}

/** "Xếp lại": trả 4 người về khay rồi lấy cách xếp kế tiếp chưa đưa ra. */
export function reshuffle(board, ci, people, nowMs, { avoid = new Set(), ...opts } = {}) {
  return autoFill(clearCourt(board, ci), ci, people, nowMs, { ...opts, avoid });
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

/**
 * Ghi sân đã đặt của ngày {courts, time, note} và chỉnh số tab sân theo đó.
 * Bớt sân thì chỉ bỏ các sân TRỐNG ở cuối, không đụng sân đang có người.
 */
export function setPlan(board, plan) {
  let b = { ...board, plan };
  if (!plan.courts) return b;
  while (b.courts.length < plan.courts) b = addCourt(b);
  while (b.courts.length > plan.courts && !b.courts[b.courts.length - 1].slots.some(Boolean)) b = { ...b, courts: b.courts.slice(0, -1) };
  return b;
}

/** Các ô lịch tháng "YYYY-MM", tuần bắt đầu thứ 2; null = ô trống trước ngày 1. */
export function monthCells(ym) {
  const first = `${ym}-01`;
  const lead = (new Date(first + "T00:00:00Z").getUTCDay() + 6) % 7;
  const out = Array(lead).fill(null);
  for (let d = first; d.slice(0, 7) === ym; d = shiftDay(d, 1)) out.push(d);
  return out;
}
export function shiftMonth(ym, n) {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** Xoá sân ci (người trên đó về khay). Luôn chừa ít nhất 1 sân. */
export function removeCourt(board, ci) {
  if (board.courts.length <= 1) return board;
  const courts = board.courts.filter((_, i) => i !== ci).map((c, i) => ({ ...c, name: /^Sân \d+$/.test(c.name) ? `Sân ${i + 1}` : c.name }));
  return { ...board, courts };
}

/** Bật/tắt có mặt, ghi giờ tới (seen). Tắt thì gỡ luôn khỏi sân. */
export function togglePresent(board, id, nowMs = Date.now()) {
  const at = vnIso(nowMs), old = board.seen?.[id];
  if (board.present.includes(id)) {
    const b = removeEverywhere(board, id);
    return { ...b, present: b.present.filter((x) => x !== id), seen: { ...b.seen, [id]: { in: old?.in || "", out: at } } };
  }
  const slip = old?.out && nowMs - vnTime(old.out) <= REJOIN; // bỏ nhầm rồi tick lại -> giữ giờ tới cũ
  return { ...board, present: [...board.present, id], seen: { ...board.seen, [id]: { in: slip ? old.in : at, out: "" } } };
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

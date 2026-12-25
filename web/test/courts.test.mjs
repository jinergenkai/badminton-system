// node --test test/  (không cần cài gì thêm)
import { test } from "node:test";
import assert from "node:assert/strict";
import * as C from "../src/lib/courts.js";

const NOW = Date.parse("2026-11-23T20:00:00+07:00");
const P = (id, elo, played, ended) => ({ id, name: id, elo, played, last_ended: ended || "", last_played: ended || "" });
const people = [
  P("a", 1100, 2, "2026-11-23T19:50:00"), // chờ 10'
  P("b", 1000, 1, "2026-11-23T19:20:00"), // chờ 40'
  P("c", 900, 0),                          // chưa đánh
  P("d", 1050, 2, "2026-11-23T19:30:00"), // chờ 30'
  P("e", 950, 1, "2026-11-23T19:30:00"),  // chờ 30', ít trận hơn d
  P("f", 1200, 3, "2026-11-23T19:59:00"), // chờ 1'
];
const all = people.map((p) => p.id);

const T = (hhmm) => Date.parse(`2026-11-23T${hhmm}:00+07:00`);
const R = (court, hhmm, ...ids) => ({ court, ended_at: `2026-11-23T${hhmm}:00`, team_a: ids.slice(0, 2), team_b: ids.slice(2) });
const rank = (ids, now, o) => C.rankWaiting(ids.map((id) => P(id, 1000, (o.history || []).filter((h) => [...h.team_a, ...h.team_b].includes(id)).length)), T(now), o);
const order = (l) => l.map((x) => x.p.id).join("");

test("ưu tiên: ít trận trước, bằng nhau thì chờ lâu tính từ lúc kết thúc trận", () => {
  assert.equal(order(C.rankWaiting(people, NOW)), "cbedaf");
  const history = [R("S1", "19:20", "a", "b", "c", "d"), R("S1", "19:36", "e", "f", "a", "b")];
  const r = rank(["a", "c", "e", "g"], "19:40", { history });
  assert.equal(order(r), "gcea");               // g 0 trận · c, e 1 trận nhưng c rời sân sớm hơn · a 2 trận
  assert.equal(r[1].wait, 20 * 60e3);           // c: từ 19:20, không phải từ lúc vào sân
});

test("ưu tiên: tới trước trận đầu là như nhau, kể cả tới lúc đang phông cầu", () => {
  const seen = { a: { in: "2026-11-23T18:30:00" }, b: { in: "2026-11-23T19:00:00" }, c: { in: "2026-11-21T10:00:00" }, d: { in: "2026-11-23T19:20:00" } };
  const history = [R("S1", "19:25", "w", "x", "y", "z")]; // trận đầu bắt đầu khoảng 19:10
  const r = rank(["a", "b", "c", "d"], "19:26", { history, seen, salt: "x", present: ["a", "b", "c", "d"] });
  assert.deepEqual(r.slice(0, 3).map((x) => x.wait), Array(3).fill(16 * 60e3));
  assert.equal(r[3].p.id, "d");                 // tới giữa trận đầu: không vượt người đã chờ sẵn
  const days = new Set(Array.from({ length: 12 }, (_, i) => order(rank(["a", "b", "c"], "19:00", { salt: "d" + i }))));
  assert.ok(days.size > 2);                     // hoà thì bốc thăm theo ngày, không phải luôn theo ABC
});

test("ưu tiên: tới trễ được đánh bù tới khi kém 1 trận; đánh liền thì nhường", () => {
  const history = [R("S1", "19:15", "a", "b", "c", "d"), R("S1", "19:30", "a", "b", "c", "d"), R("S1", "19:45", "a", "b", "c", "d")];
  const all4 = ["a", "b", "c", "d", "z"];
  const seen = { z: { in: "2026-11-23T19:45:00" } };
  let z = rank(all4, "19:50", { history, seen, present: all4 }).find((x) => x.p.id === "z");
  assert.equal(z.games, 1);                     // mọi người 3 trận: z tính như 1, còn được bù 2
  const more = [...history, R("S1", "20:00", "z", "a", "b", "c"), R("S1", "20:15", "z", "a", "b", "d")];
  z = rank(all4, "20:16", { history: more, seen, present: all4 }).find((x) => x.p.id === "z");
  assert.deepEqual([z.streak, z.games], [2, 4]); // 2 trận + 1 (trễ) + 1 (đang đánh liền 2)
  assert.equal(rank(all4, "20:30", { history: more, seen, present: all4 }).find((x) => x.p.id === "z").streak, 0); // đã nghỉ
});

test("tick có mặt ghi giờ tới; bỏ nhầm rồi tick lại thì giữ giờ cũ, về rồi quay lại thì tính mới", () => {
  let b = C.togglePresent({ present: [], courts: [C.emptyCourt(0)] }, "a", T("19:00"));
  assert.equal(b.seen.a.in, "2026-11-23T19:00:00");
  b = C.togglePresent(C.togglePresent(b, "a", T("19:30")), "a", T("19:32"));
  assert.equal(b.seen.a.in, "2026-11-23T19:00:00");
  b = C.togglePresent(C.togglePresent(b, "a", T("19:40")), "a", T("20:10"));
  assert.equal(b.seen.a.in, "2026-11-23T20:10:00");
});

test("khay chờ: 4 người đầu đúng là 4 người Tự xếp gọi", () => {
  const counts = { matches: 0, history: [], pickup: Array.from({ length: 9 }, (_, i) => P("p" + i, 900 + i * 30, 0)) };
  let b = { present: counts.pickup.map((p) => p.id), courts: [C.emptyCourt(0)] };
  const rounds = [];
  for (let g = 0; g < 12; g++) {
    const now = NOW + g * 15 * 60e3, v = C.mergeRounds(counts, rounds), o = { history: v.history, salt: "s" };
    const shown = C.callOrder(b, v.pickup, now, o);
    assert.equal(shown.length, 9);
    b = C.autoFill(b, 0, v.pickup, now, o);
    assert.deepEqual(shown.slice(0, 4).map((x) => x.p.id).sort(), [...b.courts[0].slots].sort());
    rounds.push(C.makeRound(b, 0, "2026-11-23", "r" + g, now + 15 * 60e3));
    b = C.clearCourt(b, 0);
  }
});

test("kiểu buổi: cân kèo lệch Elo ít hơn, giao lưu ít lặp cặp hơn, số trận vẫn đều", () => {
  const play = (mode, salt) => {
    const elos = [850, 1200, 950, 1050, 850, 1200, 1000, 950, 1050, 850];
    const counts = { matches: 0, history: [], pickup: elos.map((e, i) => P("p" + i, e, 0)) }, rounds = [];
    let b = { present: counts.pickup.map((p) => p.id), courts: [C.emptyCourt(0)], rules: { mode } }, diff = 0;
    for (let g = 0; g < 15; g++) {
      const now = NOW + g * 15 * 60e3, v = C.mergeRounds(counts, rounds);
      b = C.autoFill(b, 0, v.pickup, now, { history: v.history, salt });
      const e = b.courts[0].slots.map((id) => elos[id.slice(1)]);
      diff += Math.abs(e[0] + e[1] - e[2] - e[3]);
      rounds.push(C.makeRound(b, 0, "2026-11-23", "r" + g, now + 15 * 60e3));
      b = C.clearCourt(b, 0);
    }
    const g = C.mergeRounds(counts, rounds).pickup.map((p) => p.played);
    const duos = rounds.flatMap((r) => [r.team_a, r.team_b].map((t) => [...t].sort().join()));
    return { diff, repeat: duos.length - new Set(duos).size, spread: Math.max(...g) - Math.min(...g) };
  };
  const [fair, even, mix] = ["fair", "even", "mix"].map((m) => Array.from({ length: 10 }, (_, i) => play(m, "s" + i)) // gộp 10 buổi cho khỏi may rủi
    .reduce((a, b) => ({ diff: a.diff + b.diff, repeat: a.repeat + b.repeat, spread: Math.max(a.spread, b.spread) })));
  assert.ok(even.diff < fair.diff, `${even.diff} < ${fair.diff}`);
  assert.ok(mix.repeat <= fair.repeat, `${mix.repeat} <= ${fair.repeat}`);
  for (const x of [fair, even, mix]) assert.ok(x.spread <= 2);
});

test("cặp tránh không chung đội dù bấm Xếp lại bao nhiêu lần; cặp hợp được ghép trước", () => {
  const ps = ["a", "b", "c", "d", "e"].map((id) => P(id, 1000, 0));
  const pairs = C.pairRules([{ a: "b", b: "a", kind: "avoid" }, { a: "c", b: "a", kind: "like" }]);
  const same = (s, x, y) => [s.slice(0, 2), s.slice(2)].some((t) => t.includes(x) && t.includes(y));
  let b = { present: ps.map((p) => p.id), courts: [C.emptyCourt(0)] };
  const avoid = new Set();
  for (let i = 0; i < 25; i++) {
    b = C.reshuffle(b, 0, ps, NOW, { salt: "x", pairs, avoid });
    const s = b.courts[0].slots;
    assert.ok(!same(s, "a", "b"), s.join());
    if (i === 0 && s.includes("a") && s.includes("c")) assert.ok(same(s, "a", "c"));
    avoid.add(C.lineupKey(s));
  }
  assert.ok(avoid.size > 5);
  // hết đường tránh (a ghét cả 3 người còn lại) thì vẫn xếp được
  const all = C.pairRules(["b", "c", "d"].map((x) => ({ a: "a", b: x, kind: "avoid" })));
  const four = C.autoFill({ present: ["a", "b", "c", "d"], courts: [C.emptyCourt(0)] }, 0, ps, NOW, { pairs: all });
  assert.ok(four.courts[0].slots.every(Boolean));
});

test("luật không bù: người tới trễ tính như đã đánh đủ mức trung bình lúc tới", () => {
  const history = ["19:15", "19:30", "19:45"].map((t) => R("S1", t, "a", "b", "c", "d"));
  const o = { history, seen: { z: { in: "2026-11-23T19:45:00" } }, present: ["a", "b", "c", "d", "z"] };
  assert.equal(rank(["z"], "19:50", { ...o, late: "near" })[0].games, 1);
  assert.equal(rank(["z"], "19:50", { ...o, late: "none" })[0].games, 3);
  assert.deepEqual(C.rulesOf({ rules: { mode: "mix" } }), { mode: "mix", late: "near" });
});

test("nhãn giờ chờ", () => {
  assert.equal(C.waitLabel(people[1], NOW), "chờ 40'");
  assert.equal(C.waitLabel(people[2], NOW), "chưa đánh");
  assert.equal(C.waitLabel(P("x", 1000, 1, "2026-11-23T18:55:00"), NOW), "chờ 1h05");
});

test("tự xếp sân trống: 4 người ưu tiên, chia cặp lệch Elo ít nhất", () => {
  const b = C.autoFill({ present: all, courts: [C.emptyCourt(0)] }, 0, people, NOW);
  const s = b.courts[0].slots;
  assert.deepEqual([...s].sort(), ["b", "c", "d", "e"]);
  const elo = Object.fromEntries(people.map((p) => [p.id, p.elo]));
  const diff = Math.abs(elo[s[0]] + elo[s[1]] - elo[s[2]] - elo[s[3]]);
  assert.equal(diff, 0); // c+d = 1950 = b+e
});

test("tự xếp không lấy người vắng hoặc đang ở sân khác", () => {
  let b = { present: all.filter((x) => x !== "c"), courts: [C.emptyCourt(0), C.emptyCourt(1)] };
  b = C.place(b, 1, 0, "b");
  b = C.autoFill(b, 0, people, NOW);
  assert.ok(!b.courts[0].slots.includes("c"));
  assert.ok(!b.courts[0].slots.includes("b"));
  assert.deepEqual([...b.courts[0].slots].sort(), ["a", "d", "e", "f"]);
});

test("tự xếp sân đã có người: chỉ lấp ô trống, giữ người cũ", () => {
  let b = { present: all, courts: [C.emptyCourt(0)] };
  b = C.place(b, 0, 2, "f");
  b = C.autoFill(b, 0, people, NOW);
  assert.equal(b.courts[0].slots[2], "f");
  assert.deepEqual(b.courts[0].slots.filter((x) => x !== "f").sort(), ["b", "c", "e"]);
});

test("place: một người không bao giờ ở 2 ô; ô có người thì người cũ về khay", () => {
  let b = { present: all, courts: [C.emptyCourt(0), C.emptyCourt(1)] };
  b = C.place(b, 0, 0, "a");
  b = C.place(b, 1, 3, "a");
  assert.deepEqual(b.courts[0].slots, [null, null, null, null]);
  assert.equal(b.courts[1].slots[3], "a");
  b = C.place(b, 1, 3, "b");
  assert.equal(C.courtOf(b, "a"), -1);
  assert.equal(C.onCourtIds(b).size, 1);
});

test("bỏ có mặt thì gỡ khỏi sân; xoá sân giữ tối thiểu 1 và đánh số lại", () => {
  let b = C.place({ present: all, courts: [C.emptyCourt(0)] }, 0, 1, "d");
  b = C.togglePresent(b, "d");
  assert.ok(!b.present.includes("d"));
  assert.equal(C.courtOf(b, "d"), -1);
  b = C.addCourt(C.addCourt(b));
  b = C.removeCourt(b, 0);
  assert.deepEqual(b.courts.map((c) => c.name), ["Sân 1", "Sân 2"]);
  assert.equal(C.removeCourt(C.removeCourt(b, 0), 0).courts.length, 1);
});

test("kéo-thả: đổi chỗ giữa 2 ô, từ khay thì đẩy người cũ ra, cùng ô thì giữ nguyên", () => {
  let b = { present: all, courts: [C.emptyCourt(0), C.emptyCourt(1)] };
  b = C.place(C.place(b, 0, 0, "a"), 1, 2, "b");
  const sw = C.moveTo(b, 1, 2, "a");                 // a (sân1 ô0) -> ô của b (sân2 ô2)
  assert.equal(sw.courts[1].slots[2], "a");
  assert.equal(sw.courts[0].slots[0], "b");
  const fromTray = C.moveTo(b, 0, 0, "c");           // c từ khay đè lên a
  assert.equal(fromTray.courts[0].slots[0], "c");
  assert.equal(C.courtOf(fromTray, "a"), -1);
  assert.ok(fromTray.present.includes("c"));
  assert.equal(C.moveTo(b, 0, 0, "a"), b);
  const toEmpty = C.moveTo(b, 0, 3, "b");            // ô trống: chỉ dời
  assert.equal(toEmpty.courts[0].slots[3], "b");
  assert.equal(toEmpty.courts[1].slots[2], null);
});

test("sân đã đặt: thêm/bớt tab sân, không bỏ sân đang có người; lịch tháng", () => {
  const b0 = { present: all, courts: [C.emptyCourt(0)] };
  const b = C.setPlan(b0, { courts: 3, time: "19h", note: "" });
  assert.deepEqual([b.courts.length, b.plan.time, b0.courts.length], [3, "19h", 1]);
  const busy = C.place(b, 1, 0, "a");
  assert.equal(C.setPlan(busy, { courts: 1 }).courts.length, 2);
  assert.equal(C.setPlan(busy, { courts: 0 }).courts.length, 3); // chưa đặt -> giữ nguyên
  const m = C.monthCells("2026-12"); // 1/12/2026 là thứ 3
  assert.deepEqual([m.length, m[0], m[1], m.at(-1)], [32, null, "2026-12-01", "2026-12-31"]);
  assert.equal(C.monthCells("2027-02").length, 28); // 1/2/2027 đúng thứ 2, không nhuận
  assert.deepEqual([C.shiftMonth("2026-12", 1), C.shiftMonth("2026-01", -1)], ["2027-01", "2025-12"]);
});

test("ngày", () => {
  assert.equal(C.shiftDay("2026-11-30", 1), "2026-12-01");
  assert.equal(C.shiftDay("2026-03-01", -1), "2026-02-28");
  assert.equal(C.dayLabel("2026-11-23"), "T2 · 23/11");
});

// ---------- lịch sử + tránh lặp ----------
/** Chạy n trận liên tiếp trên `courts` sân, mỗi trận ghi lịch sử như bấm "Xong trận". */
function play(nPeople, courts, games, elo = (i) => 900 + ((i * 137) % 300)) {
  const counts = { matches: 0, history: [], pickup: Array.from({ length: nPeople }, (_, i) => P("p" + i, elo(i), 0)) };
  let b = { present: counts.pickup.map((p) => p.id), courts: Array.from({ length: courts }, (_, i) => C.emptyCourt(i)) };
  const rounds = [];
  let t = NOW;
  for (let g = 0; g < games + courts; g++) {
    const ci = g % courts;
    const r = C.makeRound(b, ci, "2026-11-23", "r" + g, t);
    if (r) rounds.push(r);
    const v = C.mergeRounds(counts, rounds);
    b = C.autoFill(C.clearCourt(b, ci), ci, v.pickup, t, { history: v.history });
    t += (15 * 60e3) / courts;
  }
  return C.mergeRounds(counts, rounds);
}
const spread = (v) => { const x = v.pickup.map((p) => p.played); return Math.max(...x) - Math.min(...x); };
const groups = (v) => new Set(v.history.map((h) => [...h.team_a, ...h.team_b].sort().join())).size;
const maxPartner = (v) => {
  const n = C.pairCounts(v.history);
  return Math.max(...v.pickup.flatMap((a) => v.pickup.filter((b) => b.id !== a.id).map((b) => n.partner(a.id, b.id))));
};

test("4 người: xoay đủ 3 cách chia cặp", () => {
  const v = play(4, 1, 6);
  assert.equal(new Set(v.history.slice(0, 3).map((h) => C.lineupKey([...h.team_a, ...h.team_b]))).size, 3);
  assert.equal(maxPartner(v), 2);
});

test("nhiều người: trộn nhóm, không ai bị bỏ lại, số trận lệch ít", () => {
  for (const [n, c, g] of [[5, 1, 10], [6, 1, 12], [7, 1, 14], [8, 1, 16], [10, 2, 20], [12, 2, 24], [16, 3, 36]]) {
    const v = play(n, c, g);
    const info = `${n} người ${c} sân: lệch ${spread(v)}, nhóm ${groups(v)}/${v.history.length}, cặp ${maxPartner(v)}`;
    if (process.env.SIM) console.log(info);
    assert.ok(spread(v) <= 2, info);
    assert.ok(groups(v) >= Math.min(5, g / 3), info);
    assert.ok(maxPartner(v) <= 4, info);
  }
});

test("xếp lại: lần lượt ra cách khác, luôn giữ 2 người chờ lâu nhất", () => {
  let b = C.autoFill({ present: all, courts: [C.emptyCourt(0)] }, 0, people, NOW);
  const avoid = new Set([C.lineupKey(b.courts[0].slots)]);
  for (let i = 0; i < 6; i++) {
    b = C.reshuffle(b, 0, people, NOW, { avoid });
    const k = C.lineupKey(b.courts[0].slots);
    assert.ok(!avoid.has(k));
    assert.ok(b.courts[0].slots.includes("c") && b.courts[0].slots.includes("b"));
    avoid.add(k);
  }
});

test("xong trận: cần đủ 4 người; số trận và giờ chờ đổi ngay, hoàn tác thì trở lại", () => {
  let b = { present: all, courts: [C.emptyCourt(0)] };
  assert.equal(C.makeRound(C.place(b, 0, 0, "a"), 0, "2026-11-23", "r1", NOW), null);
  b = C.autoFill(b, 0, people, NOW);
  const r = C.makeRound(b, 0, "2026-11-23", "r1", NOW);
  assert.equal(r.ended_at, "2026-11-23T20:00:00");
  const counts = { matches: 0, history: [], pickup: people };
  const v = C.mergeRounds(counts, [r]);
  const c = v.pickup.find((p) => p.id === "c");
  assert.deepEqual([v.matches, c.played, C.waitLabel(c, NOW + 5 * 60e3)], [1, 1, "chờ 5'"]);
  assert.deepEqual(C.mergeRounds(counts, [{ ...r, deleted: true }]).pickup, people);
  // server đã có lượt này, đang chờ xoá -> trừ đi
  const srv = { matches: 1, history: v.history, pickup: v.pickup };
  const un = C.mergeRounds(srv, [{ ...r, deleted: true }]);
  assert.deepEqual([un.matches, un.pickup.find((p) => p.id === "c").played], [0, 0]);
  // đã gửi xong mà pending chưa dọn -> không đếm đôi
  assert.equal(C.mergeRounds(srv, [r]).matches, 1);
  // đã ghép với trận app -> không đếm đôi, kết quả theo app
  const app = { ...srv, history: [{ ...v.history[0], source: "app", winner: "A" }] };
  const m = C.mergeRounds(app, [{ ...r, winner: "B" }]);
  assert.deepEqual([m.matches, m.history[0].winner], [1, "A"]);
});

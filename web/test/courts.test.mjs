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

test("ưu tiên: chưa đánh > chờ lâu > ít trận", () => {
  assert.deepEqual(C.byPriority(people, NOW).map((p) => p.id), ["c", "b", "e", "d", "a", "f"]);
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

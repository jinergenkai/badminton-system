// Hàng đợi lượt đấu chưa gửi được lên backend. Giữ ở localStorage: sân sóng yếu, đóng tab
// giữa chừng vẫn không mất. Mỗi lượt gửi theo id (idempotent) nên gửi lại thoải mái.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";

const KEY = "caulong_rounds";
const RETRY = 15000;

const read = () => { try { const a = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(a) ? a : []; } catch { return []; } };
const write = (a) => { try { localStorage.setItem(KEY, JSON.stringify(a)); } catch { /* */ } };

/**
 * { pending, put(round) }. put ghi đè bản cùng id (đổi người thắng, deleted:true = xoá).
 * onSent(round) chạy sau khi server nhận, TRƯỚC khi bỏ khỏi hàng đợi -> tải lại số trận ở
 * đó thì màn hình không bị nháy về số cũ.
 */
export function useRoundQueue({ passRef, enabled, onSent, onError }) {
  const [pending, setPending] = useState(read);
  const q = useRef(pending);
  const sending = useRef(false);
  const cb = useRef({}); cb.current = { onSent, onError };

  const set = useCallback((next) => { q.current = next; write(next); setPending(next); }, []);

  const flush = useCallback(async () => {
    if (sending.current || !passRef.current) return;
    sending.current = true;
    try {
      while (q.current.length) {
        const r = q.current[0];
        await api.saveRound(passRef.current, r);
        await cb.current.onSent?.(r);
        set(q.current.filter((x) => x !== r)); // vừa bị sửa tiếp (object khác) thì giữ lại để gửi
      }
    } catch (e) {
      cb.current.onError?.(e);
    } finally { sending.current = false; }
  }, [passRef, set]);

  useEffect(() => {
    if (!enabled) return undefined;
    flush();
    const t = setInterval(flush, RETRY);
    window.addEventListener("online", flush);
    return () => { clearInterval(t); window.removeEventListener("online", flush); };
  }, [enabled, flush]);

  const put = useCallback((r) => {
    const i = q.current.findIndex((x) => x.id === r.id);
    set(i < 0 ? [...q.current, r] : q.current.map((x, j) => (j === i ? r : x)));
    flush();
  }, [flush, set]);

  return { pending, put };
}

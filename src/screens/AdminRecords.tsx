import { useMemo, useState } from "react";
import ConfirmDialog from "../components/ConfirmDialog.tsx";
import Icon from "../components/Icon.tsx";
import { isInside, stayMs } from "../entries.ts";
import { formatDateTime, formatDuration } from "../format.ts";
import { useNow } from "../hooks.ts";
import type { Entry } from "../types.ts";

type Filter = "all" | "inside" | "out";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "inside", label: "입장 중" },
  { value: "out", label: "퇴장" },
];

interface Props {
  entries: Entry[];
  /** 기록들의 퇴장 시각을 바꾼다. (at 이 null 이면 퇴장 취소) */
  onCheckout: (ids: string[], at: number | null) => Promise<void>;
  /** 삭제를 요청한다. (확인은 관리자 화면이 받는다.) */
  onDelete: (entry: Entry) => void;
  onNotice: (tone: "ok" | "error", text: string) => void;
}

/** 관리자 화면의 방문 기록 목록: 검색, 입장·퇴장 상태별 보기, 퇴장 처리. */
export default function AdminRecords({
  entries,
  onCheckout,
  onDelete,
  onNotice,
}: Props) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = useNow();

  const insideIds = useMemo(
    () => entries.filter(isInside).map((entry) => entry.id),
    [entries],
  );
  const counts: Record<Filter, number> = {
    all: entries.length,
    inside: insideIds.length,
    out: entries.length - insideIds.length,
  };

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === "inside" && !isInside(entry)) return false;
      if (filter === "out" && isInside(entry)) return false;
      if (!keyword) return true;
      return [entry.name, entry.affiliation, entry.message].some((value) =>
        value.toLowerCase().includes(keyword),
      );
    });
  }, [entries, query, filter]);

  async function change(ids: string[], at: number | null, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await onCheckout(ids, at);
      onNotice("ok", done);
    } catch {
      onNotice("error", "퇴장 상태를 바꾸지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
      setConfirmAll(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>
          <Icon name="users" size={22} />
          방문 기록
        </h2>
        <label className="search">
          <Icon name="search" size={20} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="이름 · 소속 · 내용 검색"
            aria-label="방문 기록 검색"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      </div>

      <div className="records-bar">
        <div className="segmented" role="radiogroup" aria-label="기록 보기">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              role="radio"
              aria-checked={filter === item.value}
              onClick={() => setFilter(item.value)}
            >
              {item.label}
              <span>{counts[item.value].toLocaleString("ko-KR")}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setConfirmAll(true)}
          disabled={insideIds.length === 0 || busy}
        >
          <Icon name="logout" size={20} />
          모두 퇴장 처리
        </button>
      </div>

      {visible.length === 0 ? (
        <p className="panel-empty">
          {entries.length === 0
            ? "아직 기록이 없습니다."
            : "조건에 맞는 기록이 없습니다."}
        </p>
      ) : (
        <ul className="rows">
          {visible.map((entry) => {
            const inside = isInside(entry);
            return (
              <li key={entry.id} className="row">
                <div className="row-main">
                  <p className="row-head">
                    <strong>{entry.name}</strong>
                    {entry.affiliation && <span>{entry.affiliation}</span>}
                    <span className={inside ? "badge badge-in" : "badge"}>
                      {inside ? "입장 중" : "퇴장"}
                    </span>
                  </p>
                  <p className="row-times">
                    입장{" "}
                    <time dateTime={new Date(entry.createdAt).toISOString()}>
                      {formatDateTime(entry.createdAt)}
                    </time>
                    {entry.checkedOutAt !== null && (
                      <>
                        {" → 퇴장 "}
                        <time
                          dateTime={new Date(entry.checkedOutAt).toISOString()}
                        >
                          {formatDateTime(entry.checkedOutAt)}
                        </time>
                      </>
                    )}
                    {" · "}
                    {!inside
                      ? formatDuration(stayMs(entry, now))
                      : stayMs(entry, now) < 60_000
                        ? "방금 들어옴"
                        : `${formatDuration(stayMs(entry, now))}째`}
                  </p>
                  {entry.message && (
                    <p className="row-message">{entry.message}</p>
                  )}
                </div>
                {entry.drawing && (
                  <img
                    className="row-drawing"
                    src={entry.drawing}
                    alt="손글씨"
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                  />
                )}
                <div className="row-actions">
                  {inside ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void change(
                          [entry.id],
                          Date.now(),
                          `${entry.name} 님을 퇴장 처리했습니다.`,
                        )
                      }
                    >
                      <Icon name="logout" size={20} />
                      퇴장 처리
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy}
                      onClick={() =>
                        void change(
                          [entry.id],
                          null,
                          `${entry.name} 님의 퇴장을 취소했습니다.`,
                        )
                      }
                    >
                      <Icon name="undo" size={20} />
                      퇴장 취소
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm btn-icon"
                    onClick={() => onDelete(entry)}
                    aria-label={`${entry.name} 님의 기록 삭제`}
                  >
                    <Icon name="trash" size={20} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {confirmAll && (
        <ConfirmDialog
          tone="neutral"
          title="모두 퇴장 처리할까요?"
          message={`지금 입장 중인 ${insideIds.length}명을 현재 시각으로 퇴장 처리합니다. 행사가 끝나 퇴장을 누르지 않고 가신 분들을 정리할 때 사용하세요.`}
          confirmLabel="모두 퇴장 처리"
          busy={busy}
          onConfirm={() =>
            void change(
              insideIds,
              Date.now(),
              `${insideIds.length}명을 퇴장 처리했습니다.`,
            )
          }
          onCancel={() => setConfirmAll(false)}
        />
      )}
    </section>
  );
}

import { useMemo, useRef, useState, type FormEvent } from "react";
import Icon from "../components/Icon.tsx";
import { findByName, isInside, LIMITS, nameKey, stayMs } from "../entries.ts";
import { formatDuration, formatShortTime } from "../format.ts";
import { useNow } from "../hooks.ts";
import { publicAffiliation } from "../privacy.ts";
import type { LinkState } from "../sync/types.ts";
import type { Entry, Settings } from "../types.ts";

interface Props {
  settings: Settings;
  entries: Entry[];
  /** 다른 태블릿(입구·출구)과의 연결 상태. */
  link: LinkState;
  /** 고른 기록을 퇴장 처리한다. 끝나면 완료 화면으로 넘어간다. */
  onCheckOut: (id: string) => Promise<void>;
  /** 입장 화면으로 간다. (입장 기록이 없는 사람용) */
  onCheckIn: () => void;
  onCancel: () => void;
}

const MINUTE = 60_000;

/**
 * 퇴장(나갈 때) 화면.
 * 다른 방문자의 이름이 드러나지 않도록 입장 중인 사람 목록은 보여 주지 않고,
 * 입장할 때 적은 이름을 그대로 입력했을 때만 그 사람의 기록을 보여 준다.
 */
export default function CheckOut({
  settings,
  entries,
  link,
  onCheckOut,
  onCheckIn,
  onCancel,
}: Props) {
  const [name, setName] = useState("");
  /** "찾기"를 누른 이름. 찾지 못했다는 안내는 누른 뒤에만 보여 준다. */
  const [searched, setSearched] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const now = useNow();

  const key = nameKey(name);
  const matches = useMemo(() => findByName(entries, name), [entries, name]);
  const inside = matches.filter(isInside);
  // 기록은 최신순이므로 처음 찾은 것이 가장 최근에 퇴장한 기록이다.
  const lastOut = matches.find((entry) => !isInside(entry));
  const asked = searched !== null && searched === key;

  function handleSearch(event: FormEvent) {
    event.preventDefault();
    if (!key) {
      setError("이름을 입력해 주세요.");
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setSearched(key);
    // 화면 키보드를 내려 결과가 가려지지 않게 한다.
    inputRef.current?.blur();
  }

  async function leave(id: string) {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    try {
      await onCheckOut(id);
    } catch {
      setError("퇴장을 기록하지 못했습니다. 다시 한 번 눌러 주세요.");
      setBusyId(null);
    }
  }

  return (
    <main className="screen checkout">
      <header className="topbar">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          <Icon name="arrow-left" size={22} />
          처음으로
        </button>
        <h1 className="topbar-title">퇴장하기</h1>
        <img
          className="topbar-logo"
          src="./logo-mark.png"
          alt=""
          draggable={false}
        />
      </header>

      <form
        className="form-card checkout-form"
        onSubmit={handleSearch}
        noValidate
      >
        <label className="field">
          <span className="field-label">입장할 때 적은 이름</span>
          <input
            ref={inputRef}
            className="input"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            maxLength={LIMITS.name}
            placeholder="홍길동"
            autoFocus
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
            aria-invalid={error !== null && !key}
          />
        </label>
        <button type="submit" className="btn btn-light btn-lg">
          <Icon name="search" size={24} />
          찾기
        </button>
      </form>

      <div className="checkout-result" aria-live="polite">
        {error && <p className="form-error">{error}</p>}

        {inside.length > 0 ? (
          <>
            {inside.length > 1 && (
              <p className="checkout-hint">
                같은 이름의 입장 기록이 {inside.length}건 있습니다. 본인의
                기록을 골라 주세요.
              </p>
            )}
            <ul className="matches">
              {inside.map((entry) => {
                const affiliation = publicAffiliation(entry, settings);
                const stay = stayMs(entry, now);
                return (
                  <li key={entry.id} className="match">
                    <div className="match-main">
                      <p className="match-name">
                        <strong>{entry.name}</strong>
                        {affiliation && <span>{affiliation}</span>}
                      </p>
                      <p className="match-time">
                        <Icon name="clock" size={18} />
                        {formatShortTime(entry.createdAt)} 입장 ·{" "}
                        {stay < MINUTE
                          ? "방금 들어옴"
                          : `${formatDuration(stay)}째`}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-lg"
                      onClick={() => void leave(entry.id)}
                      disabled={busyId !== null}
                    >
                      <Icon name="logout" size={24} />
                      {busyId === entry.id ? "처리 중…" : "퇴장하기"}
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        ) : asked && lastOut ? (
          <div className="checkout-empty">
            <Icon name="check" size={40} />
            <h2>이미 퇴장하셨습니다</h2>
            <p>
              {formatShortTime(lastOut.checkedOutAt ?? lastOut.createdAt)}에
              퇴장이 기록되어 있습니다. 다시 들어오셨다면 입장부터 해 주세요.
            </p>
            <button type="button" className="btn btn-ghost" onClick={onCheckIn}>
              <Icon name="login" size={22} />
              입장하러 가기
            </button>
          </div>
        ) : asked ? (
          <div className="checkout-empty">
            <Icon name="search" size={40} />
            <h2>입장 기록을 찾지 못했습니다</h2>
            <p>
              입장할 때 적은 이름과 똑같이 입력했는지 확인해 주세요. 입장을 하지
              않으셨다면 입장부터 해 주세요.
            </p>
            <button type="button" className="btn btn-ghost" onClick={onCheckIn}>
              <Icon name="login" size={22} />
              입장하러 가기
            </button>
          </div>
        ) : (
          <p className="checkout-hint">
            이름을 입력하면 입장 기록을 찾아 드립니다. 다른 분의 기록은 보이지
            않습니다.
          </p>
        )}

        {/* 입구 태블릿과 끊겨 있으면 방금 입장한 사람의 기록이 아직 오지 않았을 수 있다. */}
        {link !== "off" && link !== "online" && inside.length === 0 && (
          <p className="checkout-offline" role="status">
            <Icon name="alert" size={20} />
            다른 태블릿과의 연결이 끊겨 있어, 방금 입장한 분의 기록이 아직
            도착하지 않았을 수 있습니다. 잠시 뒤 다시 찾아 보거나 진행 요원에게
            알려 주세요.
          </p>
        )}
      </div>
    </main>
  );
}

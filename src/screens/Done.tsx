import { useEffect, useState, type CSSProperties } from "react";
import Icon from "../components/Icon.tsx";
import { stayMs } from "../entries.ts";
import { formatClock, formatDuration } from "../format.ts";
import type { Entry } from "../types.ts";

const RETURN_SECONDS = 6;

interface Props {
  /** in: 방금 입장했다. out: 방금 퇴장했다. */
  kind: "in" | "out";
  entry: Entry;
  /** 지금까지의 방문자 수. (입장했을 때 "N번째 방문자"로 보여 준다.) */
  count: number;
  onHome: () => void;
}

export default function Done({ kind, entry, count, onHome }: Props) {
  const [secondsLeft, setSecondsLeft] = useState(RETURN_SECONDS);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setSecondsLeft((value) => value - 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // 다음 방문자를 위해 자동으로 첫 화면으로 돌아간다.
  useEffect(() => {
    if (secondsLeft <= 0) onHome();
  }, [secondsLeft, onHome]);

  const left = kind === "out";
  // 퇴장 시각이 적힌 기록이므로 머문 시간은 지금 시각과 무관하게 정해진다.
  const stayed = formatDuration(stayMs(entry, entry.createdAt));

  return (
    <main className={left ? "screen done done-out" : "screen done"}>
      <div className="done-check" aria-hidden="true">
        <Icon name={left ? "logout" : "check"} size={left ? 56 : 64} />
      </div>
      <p className="eyebrow">
        {left ? "퇴장 완료" : `${count.toLocaleString("ko-KR")}번째 방문자`}
      </p>
      <h1 className="done-title">
        <span>{entry.name}</span> 님, {left ? "안녕히 가세요!" : "환영합니다!"}
      </h1>
      {left ? (
        <dl className="done-facts">
          <div>
            <dt>입장</dt>
            <dd>{formatClock(entry.createdAt)}</dd>
          </div>
          <div>
            <dt>퇴장</dt>
            <dd>{formatClock(entry.checkedOutAt ?? entry.createdAt)}</dd>
          </div>
          <div>
            <dt>머문 시간</dt>
            <dd>{stayed}</dd>
          </div>
        </dl>
      ) : (
        <p className="done-text">
          입장이 기록되었습니다. 나가실 때 <strong>퇴장</strong>을 눌러 주세요.
        </p>
      )}
      <button type="button" className="btn btn-light btn-xl" onClick={onHome}>
        처음으로
      </button>
      <div className="done-return">
        <div
          className="done-bar"
          style={{ "--duration": `${RETURN_SECONDS}s` } as CSSProperties}
          aria-hidden="true"
        >
          <span />
        </div>
        <p>{Math.max(secondsLeft, 0)}초 뒤 처음 화면으로 돌아갑니다</p>
      </div>
    </main>
  );
}

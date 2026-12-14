import { useMemo } from "react";
import Icon from "../components/Icon.tsx";
import { formatShortTime } from "../format.ts";
import { useColumnCount } from "../hooks.ts";
import { publicAffiliation, publicName } from "../privacy.ts";
import type { Entry, Settings } from "../types.ts";

interface Props {
  settings: Settings;
  entries: Entry[];
  onBack: () => void;
  onWrite: () => void;
}

/** 카드 한 열에 필요한 최소 너비 (여백 포함). */
const COLUMN_MIN_WIDTH = 330;

export default function Wall({ settings, entries, onBack, onWrite }: Props) {
  const columnCount = useColumnCount(COLUMN_MIN_WIDTH);
  // 최신 글이 왼쪽 위부터 가로로 읽히도록 한 장씩 번갈아 열에 나눠 담는다.
  // (열마다 따로 쌓여 카드 높이가 달라도 빈틈이 생기지 않는다.)
  const columns = useMemo(() => {
    const result: Entry[][] = Array.from({ length: columnCount }, () => []);
    entries.forEach((entry, index) => result[index % columnCount].push(entry));
    return result;
  }, [entries, columnCount]);

  return (
    <main className="screen wall">
      <header className="topbar topbar-sticky">
        <button type="button" className="btn btn-ghost" onClick={onBack}>
          <Icon name="arrow-left" size={22} />
          처음으로
        </button>
        <h1 className="topbar-title">
          방명록
          <span className="topbar-count">
            {entries.length.toLocaleString("ko-KR")}
          </span>
        </h1>
        <button type="button" className="btn btn-primary" onClick={onWrite}>
          <Icon name="pen" size={22} />
          남기기
        </button>
      </header>

      {entries.length === 0 ? (
        <div className="empty">
          <img src="./logo-mark.png" alt="" draggable={false} />
          <p>아직 남겨진 방문록이 없습니다.</p>
          <button
            type="button"
            className="btn btn-primary btn-xl"
            onClick={onWrite}
          >
            <Icon name="pen" size={28} />첫 방문록 남기기
          </button>
        </div>
      ) : (
        <div
          className="wall-columns"
          style={{
            gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))`,
          }}
        >
          {columns.map((column, index) => (
            <ul key={index} className="wall-column">
              {column.map((entry) => (
                <Card key={entry.id} entry={entry} settings={settings} />
              ))}
            </ul>
          ))}
        </div>
      )}
    </main>
  );
}

function Card({ entry, settings }: { entry: Entry; settings: Settings }) {
  // 방명록은 여러 사람이 보는 화면이므로 설정에 따라 가린 이름·소속만 쓴다.
  const name = publicName(entry, settings);
  const affiliation = publicAffiliation(entry, settings);
  return (
    <li className="card">
      {entry.drawing && (
        <img
          className="card-drawing"
          src={entry.drawing}
          alt={`${name} 님의 손글씨`}
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      )}
      {entry.message && <p className="card-message">{entry.message}</p>}
      <p className="card-meta">
        <strong>{name}</strong>
        {affiliation && <span>{affiliation}</span>}
        <time dateTime={new Date(entry.createdAt).toISOString()}>
          {formatShortTime(entry.createdAt)}
        </time>
      </p>
    </li>
  );
}

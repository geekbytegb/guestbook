import { useEffect, useMemo, useState } from "react";
import Icon from "../components/Icon.tsx";
import { countInside, countOnDay } from "../entries.ts";
import { formatDayClock } from "../format.ts";
import { useLongPress, useNow } from "../hooks.ts";
import { publicAffiliation, publicName } from "../privacy.ts";
import type { LinkState } from "../sync/types.ts";
import type { Entry, Settings } from "../types.ts";

const LINK_LABEL: Record<Exclude<LinkState, "off">, string> = {
  connecting: "태블릿 연결 중",
  online: "태블릿 연결됨",
  offline: "연결 끊김 · 이 태블릿에 저장 중",
  denied: "연결 등록 필요",
};

interface Props {
  settings: Settings;
  entries: Entry[];
  /** 다른 태블릿(입구·출구)과의 연결 상태. */
  link: LinkState;
  /** 입장(들어올 때): 방문록 작성 화면으로. */
  onCheckIn: () => void;
  /** 퇴장(나갈 때): 퇴장 화면으로. */
  onCheckOut: () => void;
  onWall: () => void;
  onAdmin: () => void;
}

/** 첫 화면에 번갈아 보여 줄 최근 한마디 수. */
const QUOTE_COUNT = 6;
const QUOTE_INTERVAL_MS = 6000;

export default function Home({
  settings,
  entries,
  link,
  onCheckIn,
  onCheckOut,
  onWall,
  onAdmin,
}: Props) {
  // 관리자 화면은 방문자 눈에 띄지 않게 로고를 길게 눌러서 연다.
  const admin = useLongPress(onAdmin);
  const now = useNow(10_000);

  const quotes = useMemo(
    () =>
      settings.showWall
        ? entries.filter((entry) => entry.message).slice(0, QUOTE_COUNT)
        : [],
    [entries, settings.showWall],
  );
  const [quoteIndex, setQuoteIndex] = useState(0);
  useEffect(() => {
    if (quotes.length < 2) return;
    const timer = window.setInterval(
      () => setQuoteIndex((index) => index + 1),
      QUOTE_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
  }, [quotes.length]);
  const quote = quotes.length > 0 ? quotes[quoteIndex % quotes.length] : null;

  const total = entries.length;
  const today = countOnDay(entries, new Date(now));
  const inside = countInside(entries);

  return (
    <main className="screen home">
      <header className="home-top">
        <p className="eyebrow">Guestbook · 방문록</p>
        <div className="home-top-right">
          {/* 입구·출구 태블릿을 연결해 쓸 때만, 진행자가 한눈에 볼 수 있게 상태를 보여 준다. */}
          {link !== "off" && (
            <p className={`home-link home-link-${link}`}>
              <span aria-hidden="true" />
              {LINK_LABEL[link]}
            </p>
          )}
          <p className="home-clock">
            <Icon name="clock" size={18} />
            <time dateTime={new Date(now).toISOString()}>
              {formatDayClock(now)}
            </time>
          </p>
        </div>
      </header>

      <div className="home-main">
        <button
          type="button"
          className={admin.pressing ? "home-logo pressing" : "home-logo"}
          aria-label="Geek Byte"
          onContextMenu={(event) => event.preventDefault()}
          {...admin.handlers}
        >
          <img
            src="./logo.png"
            alt=""
            width={1040}
            height={820}
            draggable={false}
          />
        </button>

        <h1 className="home-title">{settings.title}</h1>
        {settings.subtitle && (
          <p className="home-subtitle">{settings.subtitle}</p>
        )}

        <div className="home-actions">
          <button type="button" className="tile tile-in" onClick={onCheckIn}>
            <span className="tile-icon">
              <Icon name="login" size={34} />
            </span>
            <span className="tile-text">
              <strong>입장</strong>
              <small>들어올 때 · 방문록 남기기</small>
            </span>
          </button>
          <button type="button" className="tile tile-out" onClick={onCheckOut}>
            <span className="tile-icon">
              <Icon name="logout" size={34} />
            </span>
            <span className="tile-text">
              <strong>퇴장</strong>
              <small>나갈 때 · 이름만 입력</small>
            </span>
          </button>
        </div>

        <div className="home-quote-slot">
          {quote && (
            <figure className="home-quote" key={quote.id}>
              <blockquote>{quote.message.replace(/\s+/g, " ")}</blockquote>
              <figcaption>
                {[
                  publicName(quote, settings),
                  publicAffiliation(quote, settings),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </figcaption>
            </figure>
          )}
        </div>
      </div>

      <footer className="home-footer">
        {total > 0 ? (
          <ul className="home-stats">
            <li className={inside > 0 ? "live" : undefined}>
              지금 <strong>{inside.toLocaleString("ko-KR")}</strong>명 방문 중
            </li>
            <li>
              오늘 <strong>{today.toLocaleString("ko-KR")}</strong>명
            </li>
            <li>
              지금까지 <strong>{total.toLocaleString("ko-KR")}</strong>명
            </li>
          </ul>
        ) : (
          <p className="home-stats-empty">첫 번째 방문자가 되어 주세요</p>
        )}
        <div className="home-links">
          {settings.showWall && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onWall}
            >
              <Icon name="book" size={20} />
              방명록 보기
            </button>
          )}
          {/* PIN 을 정하기 전(처음 설치한 직후)에만 보이는 버튼. */}
          {!settings.pin && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={onAdmin}
            >
              <Icon name="lock" size={20} />
              관리자 설정
            </button>
          )}
        </div>
      </footer>
    </main>
  );
}

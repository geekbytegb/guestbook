import { useCallback, useEffect, useRef, useState } from "react";
import Icon from "./components/Icon.tsx";
import Snowfall from "./components/Snowfall.tsx";
import SignaturePad, {
  type SignaturePadHandle,
} from "./components/SignaturePad.tsx";
import { useAppUpdate, useIdle, useNow, useWakeLock } from "./hooks.ts";
import { installPressSounds, playSound } from "./sound.ts";
import {
  actions,
  errors,
  mealLabel,
  meals,
  request,
  requestId,
  time,
  transitions,
  type Action,
  type Meal,
  type Person,
  type Reply,
  type Role,
  type View,
} from "./workshop.ts";

const KEY = "gb-winter26-kiosk";
const light = "btn btn-light",
  red = "btn btn-primary",
  ghost = "btn btn-ghost btn-sm";
function saved() {
  try {
    return sessionStorage.getItem(KEY) || "";
  } catch {
    return "";
  }
}
function remember(token: string) {
  try {
    if (token) sessionStorage.setItem(KEY, token);
    else sessionStorage.removeItem(KEY);
  } catch {
    /* 브라우저에서 저장을 막은 경우 현재 화면만 유지한다. */
  }
}

function Clock() {
  const now = useNow(1000);
  return <time>{time(now)}</time>;
}

export default function Workshop() {
  const [admin, setAdmin] = useState(false);
  useWakeLock();
  useEffect(() => {
    window.__guestbookStarted?.();
    return installPressSounds();
  }, []);
  return (
    <div className="ws">
      <Session
        key={String(admin)}
        role={admin ? "admin" : "kiosk"}
        switchMode={() => setAdmin(!admin)}
      />
    </div>
  );
}

function Session({ role, switchMode }: { role: Role; switchMode: () => void }) {
  const admin = role === "admin";
  const [token, setToken] = useState(() => (admin ? "" : saved()));
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [offline, setOffline] = useState(false);
  const [person, setPerson] = useState("");
  const [signing, setSigning] = useState<{
    action: Action;
    key: string;
    last: number;
  }>();
  const [done, setDone] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("전체");
  const [history, setHistory] = useState(false);
  const [image, setImage] = useState("");
  const [password, setPassword] = useState("");
  const version = useRef(0);
  const sending = useRef(false);
  const polling = useRef(false);
  const current = view?.people.find((p) => p.id === person);
  const home = useCallback(() => {
    setPerson("");
    setSigning(undefined);
    setQuery("");
    setFilter("전체");
    setDone("");
    setMessage("");
    setImage("");
    setHistory(false);
    window.scrollTo(0, 0);
  }, []);
  const exit = useCallback(() => {
    ++version.current;
    if (token) void request(role, token, "logout");
    if (!admin) remember("");
    setToken("");
    setView(undefined);
    setPassword("");
    home();
    if (admin) switchMode();
  }, [role, token, admin, home, switchMode]);
  useIdle(admin && !busy, 180000, exit);
  useIdle(
    !admin && !busy && !!(person || query || filter !== "전체"),
    90000,
    home,
  );
  useAppUpdate(!admin && !person && !busy && !query && !password);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(home, 3200);
    return () => clearTimeout(t);
  }, [done, home]);

  const accept = useCallback(
    (res: Reply) => {
      setOffline(res.error === "network" || res.error === "error");
      if (res.error === "expired") {
        if (!admin) remember("");
        setToken("");
        setView(undefined);
        home();
        setMessage(errors.expired);
        return;
      }
      if (res.people && res.open)
        setView({ people: res.people, open: res.open, events: res.events });
    },
    [admin, home],
  );

  // 읽기가 쓰기보다 늦게 도착해도 방금 저장된 상태를 되돌리지 않는다.
  const refresh = useCallback(async () => {
    if (!token || sending.current || polling.current || document.hidden) return;
    polling.current = true;
    const id = version.current;
    const res = await request(role, token, "read");
    polling.current = false;
    if (version.current !== id) return;
    accept(res);
    if (!res.ok && res.error !== "network")
      setMessage(errors[res.error || ""] || errors.error);
  }, [token, role, accept]);
  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [refresh, token]);

  async function send(op: string, body: object) {
    if (sending.current) return;
    sending.current = true;
    const id = ++version.current;
    setBusy(true);
    setMessage("");
    const res = await request(role, token, op, body);
    sending.current = false;
    if (id !== version.current) return;
    setBusy(false);
    accept(res);
    if (!res.ok) {
      if (
        ["received", "stale", "closed", "unregistered"].includes(
          res.error || "",
        )
      )
        setSigning(undefined);
      setMessage(errors[res.error || ""] || errors.error);
      playSound("error");
      return;
    }
    if (op === "login" && res.token) {
      if (!admin) remember(res.token);
      setToken(res.token);
      setPassword("");
    }
    if (op === "sign" && signing && current) {
      setDone(current.name + " 님, " + actions[signing.action] + " 완료");
      playSound(["exit", "leave"].includes(signing.action) ? "out" : "in");
      setSigning(undefined);
    }
    if (op === "signature" && res.png) {
      setImage(res.png);
      window.scrollTo(0, 0);
    }
  }
  const notice = message ? (
    <p className="ws-alert" role="alert">
      {message}
    </p>
  ) : null;
  const changeMode = () => {
    home();
    switchMode();
  };
  if (!view)
    return (
      <main className="ws-gate">
        <Snowfall />
        <div className="ws-lock">
          <img src="./logo.png" alt="Geek Byte Winter ’26" />
          <div className="ws-login">
            <p className="ws-kicker">
              GEEK BYTE &nbsp; / &nbsp; WINTER WORKSHOP
            </p>
            <h1>{admin ? "관리자 로그인" : "겨울 워크숍 출석부"}</h1>
            {token ? (
              <>
                <p>
                  {offline ? errors.network : "출석부를 불러오고 있습니다…"}
                </p>
                {notice}
                <button className={light} onClick={refresh}>
                  다시 연결
                </button>
                <button className={ghost} onClick={exit}>
                  로그아웃
                </button>
              </>
            ) : (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void send("login", { password });
                  }}
                >
                  <label htmlFor="access">
                    {admin ? "관리자" : "키오스크"} 비밀번호
                  </label>
                  <div className="ws-field">
                    <Icon name="lock" size={21} />
                    <input
                      id="access"
                      type="password"
                      autoComplete="off"
                      placeholder="비밀번호를 입력하세요"
                      value={password}
                      maxLength={256}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setMessage("");
                      }}
                    />
                  </div>
                  {notice}
                  <button className={red} disabled={busy || !password}>
                    {busy
                      ? "확인 중…"
                      : admin
                        ? "관리자 페이지 열기"
                        : "키오스크 시작"}{" "}
                    <Icon name="login" size={21} />
                  </button>
                </form>
                <button
                  className="ws-simple"
                  onClick={changeMode}
                  disabled={busy}
                >
                  <Icon name={admin ? "arrow-left" : "shield"} size={18} />
                  {admin ? "키오스크로 돌아가기" : "관리자 로그인"}
                </button>
              </>
            )}
          </div>
        </div>
      </main>
    );

  const people = [...view.people].sort((a, b) =>
    a.name.localeCompare(b.name, "ko"),
  );
  const filtered = people.filter(
    (p) =>
      (filter === "전체" || p.roles.includes(filter)) &&
      p.name.includes(query.replace(/\s/g, "")),
  );
  function select(action: Action) {
    if (!current) return;
    setMessage("");
    setSigning({ action, key: requestId(), last: current.last });
  }
  const header = (
    <header className="ws-bar">
      <img src="./logo-mark.png" alt="" />
      <strong>Geek Byte</strong>
      <span>{admin ? "관리자" : "겨울 워크숍"}</span>
      <Clock />
      {admin ? (
        <button className={ghost} disabled={busy} onClick={exit}>
          <Icon name="lock" size={17} />
          관리 종료
        </button>
      ) : (
        !current && (
          <>
            <button className={ghost} onClick={changeMode}>
              <Icon name="shield" size={17} />
              관리자
            </button>
            <button aria-label="키오스크 잠금" className={ghost} onClick={exit}>
              <Icon name="lock" size={17} />
            </button>
          </>
        )
      )}
    </header>
  );
  const toolbar = (
    <div className="ws-tools">
      <div className="ws-field">
        <Icon name="search" size={21} />
        <input
          type="search"
          autoComplete="off"
          aria-label="이름 검색"
          placeholder="이름 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="ws-filters">
        {["전체", "멤버", "파트너", "게스트", "강사"].map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            onClick={() => setFilter(f)}
          >
            {f}
          </button>
        ))}
      </div>
    </div>
  );
  const empty = filtered.length === 0 && (
    <div className="ws-empty">
      <p>일치하는 이름이 없습니다.</p>
      <button
        className={ghost}
        onClick={() => {
          setFilter("전체");
          setQuery("");
        }}
      >
        전체 명단 보기
      </button>
    </div>
  );
  return (
    <main className="ws-page">
      {header}
      {offline && (
        <div className="ws-alert" role="status">
          시트 연결을 확인해 주세요.{" "}
          <button className={ghost} onClick={refresh}>
            다시 연결
          </button>
        </div>
      )}
      {done ? (
        <div className="ws-empty" role="status">
          <div className="ws-check">
            <Icon name="check" size={54} />
          </div>
          <h1>{done}</h1>
          <p>잠시 후 첫 화면으로 돌아갑니다.</p>
          <button className={light} onClick={home}>
            다음 사람
          </button>
        </div>
      ) : admin ? (
        <section>
          <div className="ws-title">
            <h1>{history ? "서명 기록" : "식사 관리"}</h1>
            <button
              className={ghost}
              disabled={busy}
              onClick={() => {
                setHistory(!history);
                setImage("");
                setMessage("");
              }}
            >
              <Icon name="book" size={18} />
              {history ? "식사 관리" : "서명 기록"}
            </button>
          </div>
          {notice}
          {image ? (
            <div className="ws-empty">
              <img className="ws-image" src={image} alt="저장된 서명" />
              <button className={light} onClick={() => setImage("")}>
                기록으로 돌아가기
              </button>
            </div>
          ) : (
            <>
              {!history && (
                <div className="ws-pair">
                  {meals.map((m) => (
                    <div className="ws-service" key={m}>
                      <div>
                        <strong>
                          {mealLabel[m]} ·{" "}
                          {view.open[m] ? "배식 중" : "배식 꺼짐"}
                        </strong>
                        <p>
                          신청 {people.filter((p) => p.applied[m]).length}명 ·
                          수령 {people.filter((p) => p.received[m]).length}명
                        </p>
                      </div>
                      <button
                        className={view.open[m] ? red : light}
                        disabled={busy}
                        onClick={() =>
                          send("configure", { meal: m, value: !view.open[m] })
                        }
                      >
                        {mealLabel[m]} {view.open[m] ? "종료" : "시작"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {toolbar}
              {history ? (
                <div className="ws-log">
                  {view.events?.length ? (
                    view.events
                      .slice()
                      .reverse()
                      .filter((e) => filtered.some((p) => p.id === e.id))
                      .map((e) => (
                        <button
                          className="ws-event"
                          key={e.key}
                          disabled={busy}
                          onClick={() => send("signature", { key: e.key })}
                        >
                          <span>
                            {new Date(e.at + 32400000)
                              .toISOString()
                              .slice(5, 10)}{" "}
                            {time(e.at)}
                          </span>
                          <b>{people.find((p) => p.id === e.id)?.name}</b>
                          {actions[e.action]}
                          <span>서명 보기</span>
                        </button>
                      ))
                  ) : (
                    <p>아직 서명 기록이 없습니다.</p>
                  )}
                </div>
              ) : (
                <>
                  <p className="ws-caption" role="status">
                    {busy
                      ? "저장 중…"
                      : "신청 항목을 체크하면 바로 저장됩니다."}
                  </p>
                  <div className="ws-table">
                    <div>
                      <b>이름 · 상태</b>
                      <b>점심 신청</b>
                      <b>저녁 신청</b>
                    </div>
                    {filtered.map((p) => (
                      <div key={p.id}>
                        <strong>
                          {p.name} <small>{p.status}</small>
                        </strong>
                        {meals.map((m) =>
                          p.received[m] ? (
                            <span key={m}>수령 {time(p.received[m])}</span>
                          ) : (
                            <label key={m}>
                              <input
                                type="checkbox"
                                aria-label={
                                  p.name + " " + mealLabel[m] + " 신청"
                                }
                                checked={p.applied[m]}
                                disabled={busy}
                                onChange={() =>
                                  send("configure", {
                                    meal: m,
                                    value: !p.applied[m],
                                    id: p.id,
                                  })
                                }
                              />
                            </label>
                          ),
                        )}
                      </div>
                    ))}
                  </div>
                </>
              )}
              {empty}
            </>
          )}
        </section>
      ) : current ? (
        <section className="ws-person">
          <button
            className={ghost}
            disabled={busy}
            onClick={() => {
              if (signing) {
                setSigning(undefined);
                setMessage("");
              } else home();
            }}
          >
            <Icon name="arrow-left" size={19} />
            {signing ? "다시 선택" : "명단으로"}
          </button>
          <h1>
            {current.name} 님{signing && " · " + actions[signing.action]}
          </h1>
          <p>
            {current.roles.join(" · ")}
            {current.org && " / " + current.org} &nbsp; · &nbsp;{" "}
            {current.status} {current.last ? time(current.last) : ""}
          </p>
          {notice}
          {signing ? (
            <Sign
              key={signing.key}
              busy={busy}
              label={actions[signing.action]}
              submit={(png) =>
                send("sign", { ...signing, id: current.id, png })
              }
            />
          ) : (
            <>
              <h2>출입 기록</h2>
              <div className="ws-pair">
                {transitions[current.status].map((a) => (
                  <button
                    key={a}
                    className={a === "exit" ? ghost : red}
                    onClick={() => select(a)}
                  >
                    <Icon
                      name={a === "enter" || a === "back" ? "login" : "logout"}
                    />
                    {actions[a]}
                  </button>
                ))}
              </div>
              <h2>식사 수령</h2>
              <div className="ws-pair">
                {meals.map((m) => (
                  <MealButton
                    key={m}
                    meal={m}
                    person={current}
                    open={view.open[m]}
                    click={(reason) =>
                      reason ? setMessage(errors[reason]) : select(m)
                    }
                  />
                ))}
              </div>
            </>
          )}
        </section>
      ) : (
        <section>
          <div className="ws-title">
            <h1>본인 이름을 선택해 주세요</h1>
            <p>
              입장 중{" "}
              <b>{people.filter((p) => p.status === "입장 중").length}</b> ·
              외출 중{" "}
              <b>{people.filter((p) => p.status === "외출 중").length}</b>
            </p>
          </div>
          {notice}
          {toolbar}
          <div className="ws-caption">
            <span>참가자 {filtered.length}명</span>
            {meals.map(
              (m) => view.open[m] && <b key={m}>{mealLabel[m]} 배식 중</b>,
            )}
          </div>
          <div className="ws-grid">
            {filtered.map((p) => (
              <button
                key={p.id}
                onClick={() => {
                  setPerson(p.id);
                  setMessage("");
                  window.scrollTo(0, 0);
                  void refresh();
                }}
              >
                <strong>{p.name}</strong>
                <span data-state={p.status}>{p.status}</span>
                <small>{p.roles.join(" · ")}</small>
              </button>
            ))}
          </div>
          {empty}
        </section>
      )}
    </main>
  );
}

function MealButton({
  meal,
  person,
  open,
  click,
}: {
  meal: Meal;
  person: Person;
  open: boolean;
  click: (reason: string) => void;
}) {
  const reason = person.received[meal]
    ? "received"
    : !person.applied[meal]
      ? "unregistered"
      : !open
        ? "closed"
        : "";
  return (
    <button
      aria-disabled={!!reason}
      className={light}
      onClick={() => click(reason)}
    >
      {mealLabel[meal]}{" "}
      {reason === "received"
        ? "수령 완료"
        : reason === "unregistered"
          ? "미신청"
          : reason === "closed"
            ? "배식 전·종료"
            : "수령"}
    </button>
  );
}

function Sign({
  busy,
  label,
  submit,
}: {
  busy: boolean;
  label: string;
  submit: (png: string) => void;
}) {
  const pad = useRef<SignaturePadHandle>(null);
  const [count, setCount] = useState(0);
  return (
    <div className="ws-sign">
      <fieldset disabled={busy}>
        <SignaturePad ref={pad} onChange={setCount} />
      </fieldset>
      <button
        className={red}
        disabled={!count || busy}
        onClick={() => {
          const png = pad.current?.toDataURL();
          if (png) submit(png);
        }}
      >
        <Icon name="check" />
        {busy ? "시트에 저장 중…" : label + " 서명 완료"}
      </button>
    </div>
  );
}

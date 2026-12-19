import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import ConfirmDialog from "./components/ConfirmDialog.tsx";
import AccessField from "./components/AccessField.tsx";
import { ReasonGate, type Choice } from "./Reason.tsx";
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
  mealIssue,
  phases,
  phaseLabel,
  meals,
  request,
  requestId,
  time,
  transitions,
  type Action,
  type Hours,
  type Meal,
  type Phase,
  type Person,
  type Reply,
  type Role,
  type View,
  type Signed,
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

function FullscreenButton() {
  const [active, setActive] = useState(() => !!document.fullscreenElement);
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    const sync = () => {
      setActive(!!document.fullscreenElement);
      setUnavailable(false);
    };
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  async function toggle() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      setUnavailable(true);
    }
  }

  const label = active ? "전체화면 종료" : "전체화면";
  return (
    <div className="ws-fullscreen">
      <button
        type="button"
        aria-label={label}
        title={active ? undefined : label}
        className={ghost}
        onClick={() => void toggle()}
      >
        <Icon name={active ? "minimize" : "maximize"} size={18} />
        {!active && <span className="ws-fullscreen-label">전체화면</span>}
      </button>
      {unavailable && (
        <p role="status">
          이 브라우저에서는 전체화면을 열 수 없습니다. 태블릿에서는 홈 화면에
          추가해 앱처럼 열 수 있습니다.
        </p>
      )}
    </div>
  );
}

export default function Workshop() {
  const [admin, setAdmin] = useState(false);
  useWakeLock();
  useEffect(() => {
    window.__guestbookStarted?.();
    return installPressSounds();
  }, []);
  return (
    <div className="ws workshop-shell">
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
  const station = useRef<HTMLElement>(null);
  const [token, setToken] = useState(() => (admin ? "" : saved()));
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [mealNotice, setMealNotice] = useState<Meal>();
  const [offline, setOffline] = useState(false);
  const [person, setPerson] = useState("");
  const [signing, setSigning] = useState<Choice>();
  const [returnFor, setReturnFor] = useState("");
  const [clearing, setClearing] = useState<string[]>();
  const [done, setDone] = useState<{ label: string; key: string }>();
  const [confirm, setConfirm] = useState(false);
  const [record, setRecord] = useState<Signed>();
  const [cancelled, setCancelled] = useState(false);
  const [retry, setRetry] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("전체");
  const [history, setHistory] = useState(false);
  const [image, setImage] = useState("");
  const [password, setPassword] = useState("");
  const [locking, setLocking] = useState(false);
  const cancelLock = useCallback(() => {
    setLocking(false);
    setPassword("");
    setMessage("");
  }, []);
  const version = useRef(0);
  const sending = useRef(false);
  const polling = useRef(false);
  const changes = useRef<BroadcastChannel | null>(null);
  const current = view?.people.find((p) => p.id === person);
  const home = useCallback(() => {
    cancelLock();
    setPerson("");
    setReturnFor("");
    setMealNotice(undefined);
    setSigning(undefined);
    setQuery("");
    setFilter("전체");
    setDone(undefined);
    setConfirm(false);
    setClearing(undefined);
    setRecord(undefined);
    setCancelled(false);
    setRetry(false);
    setImage("");
    setHistory(false);
    window.scrollTo(0, 0);
  }, [cancelLock]);
  const exit = useCallback(() => {
    ++version.current;
    if (admin && token) void request(role, token, "logout");
    if (!admin) remember("");
    setToken("");
    setView(undefined);
    home();
    if (admin) switchMode();
  }, [role, token, admin, home, switchMode]);
  useIdle(admin && !busy, 180000, exit);
  useIdle(locking && !busy, 30000, cancelLock);
  useIdle(
    !admin && !locking && !busy && !!(person || query || filter !== "전체"),
    signing && ["enter", "exit", "leave"].includes(signing.action)
      ? 215000
      : 90000,
    home,
  );
  useAppUpdate(!admin && !locking && !person && !busy && !query && !password);
  // 다른 키오스크에서 외출 또는 복귀한 경우에도 현재 안내를 최신 상태로 맞춘다.
  useEffect(() => {
    if (!busy && signing?.action === "exit" && current?.status === "외출 중") {
      setSigning(undefined);
      setRetry(false);
      setMessage("");
      setReturnFor(current.id);
    } else if (
      returnFor &&
      (current?.status !== "외출 중" || current.id !== returnFor)
    )
      setReturnFor("");
  }, [current, signing, busy, returnFor]);
  // 다른 기기에서 외출하거나 배식·수령 상태가 바뀌면 진행 중인 식사 서명도 중지한다.
  useEffect(() => {
    if (!current || !view || busy || admin) return;
    const meal = signing?.action;
    if (
      (meal === "lunch" || meal === "dinner") &&
      mealIssue(current, meal, view.phases[meal])
    ) {
      setSigning(undefined);
      setRetry(false);
      setMessage("");
      setMealNotice(meal);
    }
    if (mealNotice && !mealIssue(current, mealNotice, view.phases[mealNotice]))
      setMealNotice(undefined);
  }, [current, view, busy, admin, signing, mealNotice]);
  useEffect(() => {
    if (!done || busy || confirm) return;
    const t = setTimeout(home, cancelled ? 2200 : 8500);
    return () => clearTimeout(t);
  }, [done, home, busy, confirm, cancelled]);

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
        setView({
          people: res.people,
          mediaNotice: res.mediaNotice,
          open: res.open,
          phases: res.phases ?? {
            lunch: res.open.lunch ? "serving" : "before",
            dinner: res.open.dinner ? "serving" : "before",
          },
          events: res.events,
          schedule: res.schedule,
          testing: res.testing,
        });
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
    if (!token || locking) return;
    void refresh();
    const timer = setInterval(refresh, admin ? 10000 : 2000);
    // 같은 브라우저의 다른 탭에는 갱신 신호만 보낸다. 데이터는 서버에서 다시 확인한다.
    const channel =
      typeof BroadcastChannel === "function" ? new BroadcastChannel(KEY) : null;
    changes.current = channel;
    if (channel) channel.onmessage = refresh;
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      clearInterval(timer);
      channel?.close();
      changes.current = null;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [refresh, token, admin, locking]);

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
    setConfirm(false);
    setClearing(undefined);
    accept(res);
    if (!res.ok) {
      if (op === "login" || op === "lock") setPassword("");
      if (res.error === "expired") return;
      if (res.error === "returnFirst" && current && op === "sign") {
        setSigning(undefined);
        setRetry(false);
        if (signing?.action === "lunch" || signing?.action === "dinner")
          setMealNotice(signing.action);
        else setReturnFor(current.id);
        return;
      }
      if (op === "sign")
        setRetry(res.error === "network" || res.error === "error");
      if (res.error === "missing" && op === "delete") {
        setRecord(undefined);
        setImage("");
      }
      if (
        [
          "received",
          "stale",
          "closed",
          "unregistered",
          "qrRequired",
          "consent",
        ].includes(res.error || "")
      )
        setSigning(undefined);
      if (
        op === "sign" &&
        (signing?.action === "lunch" || signing?.action === "dinner") &&
        ["closed", "received", "unregistered"].includes(res.error || "")
      )
        setMealNotice(signing.action);
      else setMessage(errors[res.error || ""] || errors.error);
      playSound("error");
      return;
    }
    if (op === "lock") {
      exit();
      return;
    }
    if (op === "login" && res.token) {
      if (!admin) remember(res.token);
      setToken(res.token);
      setPassword("");
    }
    if (["configure", "sign", "undo", "delete", "clearTests"].includes(op))
      changes.current?.postMessage("refresh");
    if (op === "clearTests") setMessage("테스트 데이터만 삭제했습니다.");
    if (op === "configure" && "schedule" in body)
      setMessage("워크숍 시각을 저장했습니다.");
    if (op === "delete") {
      setRecord(undefined);
      setImage("");
      setMessage("서명 이미지와 기록을 삭제했습니다.");
    }
    if (op === "undo") {
      setCancelled(true);
      setMessage("");
    }
    if (op === "sign" && signing && current) {
      setDone({
        key: signing.key,
        label: current.name + " 님, " + actions[signing.action] + " 완료",
      });
      setRetry(false);
      playSound(["exit", "leave"].includes(signing.action) ? "out" : "in");
      setSigning(undefined);
    }
    if (op === "signature" && res.png) {
      setImage(res.png);
      window.scrollTo(0, 0);
    }
  }
  const mealError =
    mealNotice &&
    current &&
    view &&
    mealIssue(current, mealNotice, view.phases[mealNotice]);
  const notice =
    message || (mealError && mealError !== "returnFirst") ? (
      <p className="ws-alert" role="alert">
        {message ||
          (mealError &&
            mealNotice &&
            (mealError === "ended" || mealError === "before"
              ? mealLabel[mealNotice] + " " + errors[mealError]
              : errors[mealError]))}
      </p>
    ) : null;
  const changeMode = () => {
    home();
    switchMode();
  };
  const askLock = () => {
    setPassword("");
    setMessage("");
    setLocking(true);
  };
  if (!view || locking)
    return (
      <main className="ws-gate">
        <Snowfall />
        <div className="ws-lock">
          <img src="./logo.png" alt="Geek Byte Winter ’26" />
          <div className="ws-login">
            <div className="ws-login-top">
              <p className="ws-kicker">
                GEEK BYTE &nbsp; / &nbsp; WINTER WORKSHOP
              </p>
              <FullscreenButton />
            </div>
            <h1>
              {locking
                ? "키오스크 잠금"
                : admin
                  ? "관리자 로그인"
                  : "겨울 워크숍 출석부"}
            </h1>
            {token && !locking ? (
              <>
                <p>
                  {offline ? errors.network : "출석부를 불러오고 있습니다…"}
                </p>
                {notice}
                <button className={light} onClick={refresh}>
                  다시 연결
                </button>
                <button className={ghost} onClick={admin ? exit : askLock}>
                  {admin ? "로그아웃" : "키오스크 잠금"}
                </button>
              </>
            ) : (
              <>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (password && !busy)
                      void send(locking ? "lock" : "login", { password });
                  }}
                  onKeyDown={(e) => {
                    if (locking && !busy && e.key === "Escape") cancelLock();
                  }}
                >
                  <AccessField
                    key={locking ? "lock" : "login"}
                    admin={admin}
                    busy={busy}
                    value={password}
                    onChange={(value) => {
                      setPassword(value);
                      setMessage("");
                    }}
                  />
                  {notice}
                  <button className={red} disabled={busy || !password}>
                    {busy
                      ? "확인 중…"
                      : locking
                        ? "잠금 확인"
                        : admin
                          ? "관리자 페이지 열기"
                          : "키오스크 시작"}{" "}
                    <Icon name={locking ? "lock" : "login"} size={21} />
                  </button>
                </form>
                <button
                  className="ws-simple"
                  onClick={locking ? cancelLock : changeMode}
                  disabled={busy}
                >
                  <Icon
                    name={admin || locking ? "arrow-left" : "shield"}
                    size={18}
                  />
                  {locking
                    ? "잠금 취소"
                    : admin
                      ? "키오스크로 돌아가기"
                      : "관리자 로그인"}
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
    setMealNotice(undefined);
    setMessage("");
    setRetry(false);
    if (action === "exit" && current.status === "외출 중") {
      setReturnFor(current.id);
      return;
    }
    if (action === "enter" && !view?.mediaNotice) {
      setMessage(errors.consent);
      void refresh();
      return;
    }
    setSigning({
      action,
      mediaNotice: action === "enter" ? view?.mediaNotice : undefined,
      key: requestId(),
      last: current.last,
      testing: view?.testing,
    });
  }
  const header = (
    <header className="ws-bar">
      <img src="./logo-mark.png" alt="" />
      <strong>Geek Byte</strong>
      <span>{admin ? "관리자" : "겨울 워크숍"}</span>
      {view.testing && <b className="ws-testing">테스트</b>}
      <Clock />
      <FullscreenButton />
      {admin ? (
        <button className={ghost} disabled={busy} onClick={exit}>
          <Icon name="lock" size={17} />
          관리 종료
        </button>
      ) : (
        !signing &&
        !done && (
          <>
            <button className={ghost} onClick={changeMode}>
              <Icon name="shield" size={17} />
              관리자
            </button>
            <button
              aria-label="키오스크 잠금"
              className={ghost}
              onClick={askLock}
            >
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
  const testKeys = view.events?.filter((e) => e.test).map((e) => e.key) || [];
  return (
    <main className={admin ? "ws-page" : "ws-page kiosk-page"}>
      {current?.status === "외출 중" &&
        (returnFor === current.id || mealError === "returnFirst") && (
          <ConfirmDialog
            tone="neutral"
            title="먼저 복귀 서명을 해 주세요"
            message={
              current.name +
              " 님은 현재 외출 중입니다. 복귀 서명을 완료한 뒤 " +
              (mealError === "returnFirst" && mealNotice
                ? actions[mealNotice]
                : "퇴장") +
              "을 선택해 주세요."
            }
            cancelLabel="닫기"
            confirmLabel="복귀 서명하기"
            onCancel={() => {
              setReturnFor("");
              setMealNotice(undefined);
            }}
            onConfirm={() => {
              setReturnFor("");
              select("back");
            }}
          />
        )}
      {current &&
        signing?.action === "enter" &&
        !signing.mediaConsent &&
        signing.mediaNotice && (
          <ConfirmDialog
            tone="neutral"
            title="촬영 및 SNS 게시 동의"
            message={signing.mediaNotice}
            confirmLabel="동의하고 계속"
            cancelLabel="동의하지 않음"
            onCancel={() => {
              setSigning(undefined);
              setMessage(
                "입장을 잠시 보류했습니다. 현장 운영진에게 문의해 주세요.",
              );
            }}
            onConfirm={() => {
              if (
                current.last !== signing.last ||
                signing.mediaNotice !== view.mediaNotice
              ) {
                setSigning(undefined);
                setMessage(
                  current.last !== signing.last ? errors.stale : errors.consent,
                );
                return;
              }
              setSigning({ ...signing, mediaConsent: true });
            }}
          />
        )}
      {clearing && admin && (
        <ConfirmDialog
          title={"테스트 기록 " + clearing.length + "건을 삭제할까요?"}
          message="12월 20일 오전 9시 이전의 출입·수령 기록, 서명 이미지와 사유를 지웁니다. 명단, 식사 신청, 운영 설정과 실제 기록은 유지됩니다. 삭제 후에는 복구할 수 없습니다."
          confirmLabel="테스트 기록 삭제"
          busy={busy}
          onCancel={() => setClearing(undefined)}
          onConfirm={() => send("clearTests", { keys: clearing })}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={
            admin ? "서명 기록을 삭제할까요?" : "방금 한 서명을 취소할까요?"
          }
          message={
            (admin && record
              ? people.find((p) => p.id === record.id)?.name +
                " · " +
                actions[record.action] +
                " · " +
                time(record.at)
              : done?.label) +
            " — 서명 이미지와 기록이 삭제되고 출입 또는 수령 상태가 다시 계산됩니다. 이 작업은 되돌릴 수 없습니다."
          }
          confirmLabel={admin ? "기록 삭제" : "서명 취소"}
          cancelLabel="유지하기"
          busy={busy}
          onCancel={() => setConfirm(false)}
          onConfirm={() =>
            send(
              admin ? "delete" : "undo",
              admin && record
                ? {
                    id: record.id,
                    at: record.at,
                    action: record.action,
                    key: record.key,
                  }
                : { key: done?.key },
            )
          }
        />
      )}
      {header}
      {offline && (
        <div className="ws-alert" role="status">
          시트 연결을 확인해 주세요.{" "}
          <button className={ghost} onClick={refresh}>
            다시 연결
          </button>
        </div>
      )}
      {admin ? (
        <section>
          <div className="ws-title">
            <h1>{history ? "서명 기록" : "운영 관리"}</h1>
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
              {history ? "운영 관리" : "서명 기록"}
            </button>
          </div>
          {notice}
          {image && record ? (
            <div className="ws-empty ws-review">
              <h2>
                {people.find((p) => p.id === record.id)?.name} ·{" "}
                {actions[record.action]}
              </h2>
              <p>
                {new Date(record.at + 32400000)
                  .toISOString()
                  .slice(0, 19)
                  .replace("T", " ")}{" "}
                (한국 시간)
              </p>
              {record.reason && (
                <p className="ws-reason-text">사유 · {record.reason}</p>
              )}
              {record.action === "enter" &&
                (record.mediaNotice ? (
                  <details className="media-proof">
                    <summary>촬영·SNS 게시 동의 완료</summary>
                    <p>{record.mediaNotice}</p>
                  </details>
                ) : (
                  <p>촬영·SNS 게시 동의 기록 없음</p>
                ))}
              <img className="ws-image" src={image} alt="저장된 서명" />
              <div className="ws-file-actions">
                <a
                  className={light}
                  href={image}
                  download={
                    people.find((p) => p.id === record.id)?.name +
                    "_" +
                    actions[record.action] +
                    "_" +
                    record.at +
                    ".png"
                  }
                >
                  <Icon name="download" size={20} />
                  PNG 저장
                </a>
                <button
                  className="btn btn-danger"
                  disabled={busy}
                  onClick={() => setConfirm(true)}
                >
                  <Icon name="trash" size={20} />
                  서명 취소·삭제
                </button>
              </div>
              <button
                className={ghost}
                disabled={busy}
                onClick={() => {
                  setImage("");
                  setRecord(undefined);
                  setMessage("");
                }}
              >
                기록으로 돌아가기
              </button>
            </div>
          ) : (
            <>
              {!history && view.schedule && (
                <Schedule
                  key={view.schedule.start + view.schedule.end}
                  hours={view.schedule}
                  busy={busy}
                  save={(schedule) => send("configure", { schedule })}
                />
              )}
              {(view.testing || testKeys.length > 0) && (
                <div className="ws-tests">
                  <p>12월 20일 오전 9시 이전 기록은 테스트로 분류됩니다.</p>
                  <button
                    className={ghost}
                    disabled={busy || !testKeys.length}
                    onClick={() => setClearing(testKeys)}
                  >
                    테스트 데이터 지우기 ({testKeys.length}건)
                  </button>
                </div>
              )}
              {!history && (
                <div className="ws-pair">
                  {meals.map((m) => (
                    <div className="ws-service" key={m}>
                      <div>
                        <strong>
                          {mealLabel[m]} · {phaseLabel[view.phases[m]]}
                        </strong>
                        <p>
                          신청 {people.filter((p) => p.applied[m]).length}명 ·
                          수령 {people.filter((p) => p.received[m]).length}명
                        </p>
                      </div>
                      <div
                        className="meal-controls"
                        role="group"
                        aria-label={mealLabel[m] + " 배식 상태"}
                      >
                        {phases.map((phase) => (
                          <button
                            key={phase}
                            type="button"
                            aria-label={mealLabel[m] + " " + phaseLabel[phase]}
                            aria-pressed={view.phases[m] === phase}
                            data-phase={phase}
                            disabled={busy}
                            onClick={() => {
                              if (view.phases[m] !== phase)
                                void send("configure", { meal: m, phase });
                            }}
                          >
                            {phaseLabel[phase]}
                          </button>
                        ))}
                      </div>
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
                          onClick={() => {
                            setRecord(e);
                            void send("signature", { key: e.key });
                          }}
                        >
                          <span>
                            {new Date(e.at + 32400000)
                              .toISOString()
                              .slice(5, 10)}{" "}
                            {time(e.at)}
                          </span>
                          <b>{people.find((p) => p.id === e.id)?.name}</b>
                          <span>
                            {e.test ? "[테스트] " : ""}
                            {actions[e.action]}
                            {e.mediaNotice && " · SNS 동의"}
                            {e.reason ? " · 사유 있음" : ""}
                          </span>
                          <span>
                            {busy && record?.key === e.key
                              ? "여는 중…"
                              : "보기 · 삭제"}
                          </span>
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
      ) : (
        <div className="kiosk-layout">
          <section className="directory" aria-label="참가자 명단">
            <div className="directory-head">
              <h1>내 이름 찾기</h1>
              <span>{filtered.length}명</span>
              <div className="meal-live">
                {meals.map((m) => (
                  <b key={m} data-phase={view.phases[m]}>
                    {mealLabel[m]} {phaseLabel[view.phases[m]]}
                  </b>
                ))}
              </div>
            </div>
            <fieldset
              disabled={!!signing || !!done || busy}
              className="directory-body"
            >
              {toolbar}
              <div className="name-list" key={filter + "-" + query}>
                {filtered.map((p) => (
                  <button
                    key={p.id}
                    aria-pressed={p.id === person}
                    data-state={p.status}
                    onClick={() => {
                      setPerson(p.id);
                      setMealNotice(undefined);
                      setMessage("");
                      void refresh();
                    }}
                  >
                    <span className="name-line">
                      <strong>{p.name}</strong>
                      <span className="role">{p.roles.join("·")}</span>
                    </span>
                    <span className="status-line" data-state={p.status}>
                      {p.status}
                      {p.last > 0 && " · " + time(p.last)}
                      <Icon name="next" size={18} />
                    </span>
                  </button>
                ))}
                {empty}
              </div>
            </fieldset>
          </section>
          {current && <div className="station-shade" aria-hidden="true" />}
          <aside
            ref={station}
            className={"station" + (current ? " active" : "")}
            aria-label="서명 안내"
          >
            {!current ? (
              <Welcome people={people} />
            ) : done ? (
              <div className="ws-empty result" role="status">
                <div className="ws-check">
                  <Icon name={cancelled ? "undo" : "check"} size={48} />
                </div>
                <h2>{cancelled ? "서명을 취소했습니다" : done.label}</h2>
                {notice}
                <p>잠시 후 다음 분을 위해 초기화됩니다.</p>
                <button className={light} disabled={busy} onClick={home}>
                  다음 사람 <Icon name="next" size={20} />
                </button>
                {!cancelled && (
                  <button
                    className={ghost}
                    onClick={() => setConfirm(true)}
                    disabled={busy}
                  >
                    <Icon name="undo" size={19} />
                    방금 서명 취소
                  </button>
                )}
              </div>
            ) : (
              <div className="station-content" key={current.id}>
                <div className="person-head">
                  <span>{current.roles.join(" · ")}</span>
                  <button
                    className="ws-simple"
                    disabled={busy}
                    onClick={() => {
                      if (signing) {
                        setSigning(undefined);
                        setMessage("");
                        setRetry(false);
                      } else {
                        setPerson("");
                        setMessage("");
                      }
                    }}
                  >
                    <Icon name={signing ? "arrow-left" : "x"} size={18} />
                    {signing ? "다시 선택" : "닫기"}
                  </button>
                </div>
                <h2>
                  {current.name} 님{signing && " · " + actions[signing.action]}
                </h2>
                <p>
                  {current.org && current.org + "  ·  "}
                  {current.status} {current.last ? time(current.last) : ""}
                </p>
                {notice}
                {signing?.action === "enter" &&
                !signing.mediaConsent ? null : signing ? (
                  <ReasonGate
                    key={signing.key}
                    id={current.id}
                    choice={signing}
                    token={token}
                    restart={() => setSigning({ ...signing, key: requestId() })}
                  >
                    <Sign
                      key={signing.key}
                      busy={busy}
                      label={retry ? "다시 시도" : actions[signing.action]}
                      submit={(png) =>
                        send("sign", { ...signing, id: current.id, png })
                      }
                    />
                  </ReasonGate>
                ) : (
                  <>
                    <h3>출입 기록</h3>
                    <div className="ws-pair">
                      {transitions[current.status].map((a) => (
                        <button
                          key={a}
                          className={a === "exit" ? ghost : red}
                          onClick={() => select(a)}
                        >
                          <Icon
                            name={
                              a === "enter" || a === "back" ? "login" : "logout"
                            }
                          />
                          {actions[a]}
                        </button>
                      ))}
                    </div>
                    <h3>식사 수령</h3>
                    <div className="ws-pair">
                      {meals.map((m) => (
                        <MealButton
                          key={m}
                          meal={m}
                          person={current}
                          phase={view.phases[m]}
                          click={(reason) => {
                            setMessage("");
                            if (reason) setMealNotice(m);
                            else select(m);
                          }}
                        />
                      ))}
                    </div>
                    <p className="station-tip">
                      <Icon name="pen" size={18} />
                      항목을 고른 뒤 서명해 주세요.
                    </p>
                  </>
                )}
              </div>
            )}
          </aside>
        </div>
      )}
      {!admin && <WinterPanorama station={station} active={!!current} />}
    </main>
  );
}

function Schedule({
  hours,
  busy,
  save,
}: {
  hours: Hours;
  busy: boolean;
  save: (hours: Hours) => void;
}) {
  const [start, setStart] = useState(hours.start);
  const [end, setEnd] = useState(hours.end);
  return (
    <form
      className="ws-hours"
      onSubmit={(e) => {
        e.preventDefault();
        save({ start, end });
      }}
    >
      <div>
        <strong>12월 20일 · 한국 시간</strong>
        <p>
          입장과 퇴장은 각각 시작과 종료 전후 10분을 넘기면 사유가 필요합니다.
          외출은 항상 사유를 받습니다. 키오스크나 휴대폰에서 작성할 수 있습니다.
        </p>
      </div>
      <label>
        시작
        <input
          type="time"
          required
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
      </label>
      <label>
        종료
        <input
          type="time"
          required
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />
      </label>
      <button
        className={light}
        disabled={busy || (hours.start === start && hours.end === end)}
      >
        시간 저장
      </button>
    </form>
  );
}

function WinterPanorama({
  station,
  active,
}: {
  station: { current: HTMLElement | null };
  active: boolean;
}) {
  const scene = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const surface = scene.current;
    const panel = station.current;
    if (!surface || !panel || active) return;
    const align = () => {
      const page = surface.getBoundingClientRect();
      const box = panel.getBoundingClientRect();
      const top = box.top - page.top;
      const radius = getComputedStyle(panel).borderTopLeftRadius;
      surface.style.setProperty(
        "--window",
        `inset(${top}px ${page.right - box.right}px ${page.bottom - box.bottom}px ${box.left - page.left}px round ${radius})`,
      );
      const portrait = window.matchMedia("(max-width:840px)").matches;
      surface.style.setProperty(
        "--horizon",
        `${top + box.height * (portrait ? 0.78 : 0.67)}px`,
      );
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(surface);
    observer.observe(panel);
    window.addEventListener("resize", align);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", align);
    };
  }, [station, active]);
  return (
    <div className="winter-viewport" aria-hidden="true">
      <div
        className={active ? "winter-panorama covered" : "winter-panorama"}
        ref={scene}
      />
    </div>
  );
}

function Welcome({ people }: { people: Person[] }) {
  return (
    <div className="welcome">
      <div className="winter-lights" aria-hidden="true" />
      <div className="welcome-copy">
        <span className="ws-kicker">WINTER WORKSHOP 2026</span>
        <h2>
          겨울 워크숍 <span>출석부</span>
        </h2>
        <p>
          <Icon name="arrow-left" size={20} />
          본인 이름을 선택해 주세요
        </p>
      </div>
      <img src="./geekie.png" alt="겨울 워크숍 팻말을 든 긱이" />
      <div className="stats">
        {(["입장 중", "외출 중", "퇴장", "미입장"] as const).map((status) => (
          <div key={status}>
            <span data-state={status} className="status-line">
              {status}
            </span>
            <b>{people.filter((p) => p.status === status).length}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

function MealButton({
  meal,
  person,
  phase,
  click,
}: {
  meal: Meal;
  person: Person;
  phase: Phase;
  click: (reason: string) => void;
}) {
  const reason = mealIssue(person, meal, phase);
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
          : reason === "returnFirst"
            ? "복귀 후 수령"
            : reason
              ? phaseLabel[phase]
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
        {busy
          ? "시트에 저장 중…"
          : label === "다시 시도"
            ? label
            : label + " 서명 완료"}
      </button>
    </div>
  );
}

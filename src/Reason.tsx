import { useState, useEffect, useRef, type ReactNode } from "react";
import Icon from "./components/Icon.tsx";
import { QRCodeSVG } from "qrcode.react";
import {
  request,
  reasonRequest,
  errors,
  type Action,
  type Reply,
} from "./workshop.ts";
import { useNow } from "./hooks.ts";

export type Choice = {
  mediaNotice?: string;
  mediaConsent?: true;
  action: Action;
  key: string;
  last: number;
  testing?: boolean;
};
export function ReasonGate({
  choice,
  id,
  token,
  children,
  restart,
}: {
  choice: Choice;
  id: string;
  token: string;
  children: ReactNode;
  restart: () => void;
}) {
  const [state, setState] = useState<Reply>();
  const [deadline, setDeadline] = useState(0);
  const [direct, setDirect] = useState(false);
  const finished = useRef(false);
  useEffect(() => {
    if (!["leave", "enter", "exit"].includes(choice.action)) return;
    let stopped = false;
    let timer = 0;
    let issued = false;
    const body = { ...choice, id };
    async function check() {
      if (finished.current) return;
      const res = await request(
        "kiosk",
        token,
        issued ? "reasonStatus" : "prepare",
        body,
      );
      // 직접 제출보다 늦게 도착한 대기 응답이 서명 화면을 덮지 않게 한다.
      if (stopped || finished.current) return;
      if (!res.ok && issued && ["network", "busy"].includes(res.error || "")) {
        timer = window.setTimeout(check, 2000);
        return;
      }
      setState(res);
      if (res.ok && res.code && !res.ready) {
        if (!issued) setDeadline(Date.now() + (res.seconds || 180) * 1000);
        issued = true;
        timer = window.setTimeout(check, 2000);
      }
    }
    timer = window.setTimeout(check, 0);
    return () => {
      stopped = true;
      clearTimeout(timer);
      if (issued) void request("kiosk", token, "cancelReason", body);
    };
  }, [choice, id, token]);
  if (!["leave", "enter", "exit"].includes(choice.action) || state?.ready)
    return (
      <>
        {state?.code && (
          <p className="reason-ok" role="status">
            사유를 받았습니다. 아래에 서명해 주세요.
          </p>
        )}
        {children}
      </>
    );
  const url = new URL(location.href);
  url.search = "";
  url.hash = "reason=" + state?.code;
  return (
    <section className="reason-gate" aria-live="polite">
      {!state ? (
        <p>출입 시각을 확인하고 있습니다…</p>
      ) : state.ok && state.code ? (
        direct ? (
          <>
            <strong>{state.label} 사유 작성</strong>
            <Countdown until={deadline} />
            <ReasonInput
              code={state.code}
              back={() => setDirect(false)}
              onFinish={(result) => {
                finished.current = true;
                if (result.ok || result.error === "qrUsed")
                  setState({ ...state, ready: true });
                else setState(result);
              }}
            />
          </>
        ) : (
          <>
            <strong>{state.label} 사유가 필요합니다</strong>
            <p>휴대폰 카메라로 QR 코드를 찍어 주세요.</p>
            <QRCodeSVG
              value={url.href}
              size={256}
              marginSize={4}
              level="M"
              title="사유 작성용 일회용 QR 코드"
            />
            <Countdown until={deadline} />
            <button
              className="btn btn-ghost reason-direct"
              onClick={() => setDirect(true)}
            >
              <Icon name="pen" size={18} />
              키오스크에서 직접 작성
            </button>
            {import.meta.env.DEV && (
              <a href={url.href} target="_blank" rel="noreferrer">
                휴대폰 화면 테스트
              </a>
            )}
          </>
        )
      ) : (
        <>
          <p>{errors[state.error || ""] || errors.error}</p>
          <button className="btn btn-light" onClick={restart}>
            다시 시도
          </button>
        </>
      )}
    </section>
  );
}
function Countdown({ until }: { until: number }) {
  const now = useNow(1000);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <b aria-live="off">
      {left
        ? "남은 시간 " +
          Math.floor(left / 60) +
          ":" +
          String(left % 60).padStart(2, "0")
        : "제출 여부 확인 중…"}
    </b>
  );
}
export function ReasonForm({ code }: { code: string }) {
  const [state, setState] = useState<Reply>();

  const [done, setDone] = useState(false);

  useEffect(() => {
    window.__guestbookStarted?.();
    let active = true;
    void reasonRequest(code).then((res) => {
      if (active) setState(res);
    });
    return () => {
      active = false;
    };
  }, [code]);
  return (
    <div className="ws">
      <main className="ws-gate">
        <section className="ws-login reason-form">
          <p className="ws-kicker">GEEK BYTE &nbsp; / &nbsp; WINTER WORKSHOP</p>
          {done ? (
            <>
              <h1>사유를 제출했습니다</h1>
              <p>
                키오스크에서 서명하면 출입 기록이 저장됩니다. 이 창은 닫아도
                됩니다.
              </p>
            </>
          ) : !state ? (
            <p>QR 코드를 확인하고 있습니다…</p>
          ) : !state.ok ? (
            <>
              <h1>QR 코드 확인</h1>
              <p role="alert">{errors[state.error || ""] || errors.error}</p>
              {["network", "busy", "error"].includes(state.error || "") && (
                <button
                  className="btn btn-light"
                  onClick={() => location.reload()}
                >
                  다시 확인
                </button>
              )}
            </>
          ) : (
            <>
              <h1>{state.label} 사유 작성</h1>
              <p>
                관리자가 확인할 사유를 간단히 적어 주세요. 연락처 등 개인정보는
                적지 마세요.
              </p>
              <ReasonInput
                code={code}
                onFinish={(result) =>
                  result.ok ? setDone(true) : setState(result)
                }
              />
            </>
          )}
        </section>
      </main>
    </div>
  );
}

function ReasonInput({
  code,
  onFinish,
  back,
}: {
  code: string;
  onFinish: (result: Reply) => void;
  back?: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      className={back ? "reason-form reason-inline" : undefined}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim() || busy) return;
        setBusy(true);
        setError("");
        const result = await reasonRequest(code, text.trim());
        setBusy(false);
        if (result.ok || ["qrExpired", "qrUsed"].includes(result.error || "")) {
          setText("");
          onFinish(result);
        } else setError(errors[result.error || ""] || errors.error);
      }}
    >
      <label htmlFor="reason">
        사유 <span>{text.length} / 150</span>
      </label>
      <textarea
        id="reason"
        autoFocus={!!back}
        spellCheck={false}
        maxLength={150}
        rows={back ? 3 : 4}
        autoComplete="off"
        required
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        placeholder="사유를 입력해 주세요"
      />
      {back && <p>개인정보는 제외하고 간단히 적어 주세요.</p>}
      {error && <p role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy || !text.trim()}>
        {busy ? "제출 중…" : back ? "사유 제출 후 서명하기" : "사유 제출"}
      </button>
      {back && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={back}
        >
          <Icon name="arrow-left" size={18} />
          휴대폰 QR로 작성
        </button>
      )}
    </form>
  );
}

import { useEffect, useState, type FormEvent } from "react";
import ConfirmDialog from "../components/ConfirmDialog.tsx";
import Icon, { type IconName } from "../components/Icon.tsx";
import { formatClock } from "../format.ts";
import {
  cleanCode,
  CODE_LENGTH,
  codeLines,
  formatCode,
  inspectCode,
  maskCode,
} from "../sync/code.ts";
import { syncAvailable } from "../sync/config.ts";
import type { LinkState, SyncStatus } from "../sync/types.ts";

interface Props {
  /** 지금 쓰는 연결 키. 연결하지 않았으면 null. */
  code: string | null;
  link: LinkState;
  status: SyncStatus | null;
  /** 연결 키를 정하거나(연결) 비운다(연결 끊기). */
  onCode: (code: string | null) => void;
  /** 관리자 PIN 을 한 번 더 확인받은 뒤에 then 을 실행한다. */
  requirePin: (purpose: string, then: () => void) => void;
  onNotice: (tone: "ok" | "error", text: string) => void;
}

/** 연결 키를 화면에 그대로 띄워 두는 시간. 지나면 다시 가린다. */
const REVEAL_MS = 30_000;

const KEY_PLACEHOLDER = codeLines(formatCode("X".repeat(CODE_LENGTH))).join(
  "\n",
);

/** 관리자 화면의 "시트 연결" 구역: 태블릿 여러 대가 구글 시트 하나에 기록을 모은다. */
export default function AdminSync({
  code,
  link,
  status,
  onCode,
  requirePin,
  onNotice,
}: Props) {
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  // 키는 잠깐만 보여 주고 다시 가린다. (지나가던 사람이 화면을 보고 적어 가지 못하게)
  useEffect(() => {
    if (!revealed) return;
    const timer = window.setTimeout(() => setRevealed(false), REVEAL_MS);
    return () => window.clearTimeout(timer);
  }, [revealed]);

  function join(event: FormEvent) {
    event.preventDefault();
    const checked = inspectCode(input);
    if (checked.code === null) {
      setError(
        checked.problem === "length"
          ? `연결 키는 ${CODE_LENGTH}글자입니다. 지금 ${checked.length}글자가 입력됐습니다.`
          : "잘못 옮겨 적은 글자가 있습니다. 시트에 나온 연결 키와 한 줄씩 견주어 주세요.",
      );
      return;
    }
    setError(null);
    setInput("");
    onCode(checked.code);
    onNotice("ok", "연결 키를 저장했습니다. 시트에 연결하는 중입니다.");
  }

  function leave() {
    setConfirmLeave(false);
    setRevealed(false);
    onCode(null);
    onNotice(
      "ok",
      "시트 연결을 끊었습니다. 기록은 이 태블릿에 그대로 있습니다.",
    );
  }

  const heading = (
    <h2>
      <Icon name="link" size={22} />
      시트 연결 (입구 · 출구)
    </h2>
  );

  if (!syncAvailable) {
    return (
      <section className="panel">
        {heading}
        <p className="panel-help">
          이 배포에는 구글 시트 주소가 들어 있지 않아, 이 태블릿 한 대로만
          동작합니다. 입구와 출구에 태블릿을 따로 두려면 README의 ‘시트 준비’
          순서대로 시트를 연결한 뒤 다시 배포해 주세요.
        </p>
      </section>
    );
  }

  if (code === null) {
    const typed = cleanCode(input).length;
    return (
      <section className="panel">
        {heading}
        <p className="panel-help">
          태블릿을 여러 대 쓰려면 모든 태블릿에 같은 연결 키를 넣어 주세요.
          기록이 구글 시트 한 곳에 모이고, 입구에서 입장한 사람이 출구에서
          퇴장할 수 있습니다. 연결 키는 시트의 메뉴{" "}
          <strong>방문록 → 연결 키 만들기</strong>에서 받습니다.
        </p>
        <form className="sync-join" onSubmit={join} noValidate>
          <label className="field">
            <span className="field-label">
              연결 키{" "}
              <span className="sync-count">
                {typed} / {CODE_LENGTH}글자
              </span>
            </span>
            <textarea
              className="input sync-input"
              rows={2}
              value={input}
              onChange={(event) => {
                setInput(event.target.value);
                setError(null);
              }}
              placeholder={KEY_PLACEHOLDER}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              aria-invalid={error !== null}
            />
            {error && <span className="field-error">{error}</span>}
          </label>
          <button type="submit" className="btn btn-light">
            <Icon name="link" size={22} />
            연결
          </button>
        </form>
      </section>
    );
  }

  const view = describe(link, status);
  const lines = codeLines(revealed ? formatCode(code) : maskCode(code));
  return (
    <section className="panel">
      {heading}
      <p className={`sync-state sync-${view.tone}`} role="status">
        <Icon name={view.icon} size={20} />
        <span>{view.text}</span>
      </p>
      {link === "denied" && (
        <ol className="sync-steps">
          <li>
            시트에서 <strong>연결 키를 새로 만들었다면</strong> 예전 키는 더 쓸
            수 없습니다. 아래 ‘연결 끊기’를 누르고 새 키를 넣어 주세요.
          </li>
          <li>
            시트의 <strong>방문록</strong>·<strong>손글씨</strong> 시트를
            지웠거나 이름을 바꿨다면, 시트 메뉴의{" "}
            <strong>방문록 → 표 다시 정리</strong>를 실행해 주세요.
          </li>
          <li>고친 뒤 20초 안에 자동으로 다시 연결됩니다.</li>
        </ol>
      )}
      {status !== null && status.rejected > 0 && (
        <p className="sync-state sync-warn">
          <Icon name="alert" size={20} />
          <span>
            시트가 받지 않은 기록 {status.rejected}건이 이 태블릿에만 있습니다.
            백업 파일에는 들어갑니다.
          </span>
        </p>
      )}
      {status !== null && status.unreadable > 0 && (
        <p className="sync-state sync-warn">
          <Icon name="alert" size={20} />
          <span>
            시트에 읽을 수 없는 기록이 {status.unreadable}건 있습니다. 숨겨진
            ‘원본’ 열을 손으로 고쳤을 때 생깁니다. 이 태블릿의 기록은 그대로
            두었습니다.
          </span>
        </p>
      )}

      <div className="sync-code">
        <span className="field-label">연결 키 (비밀)</span>
        <code
          className="sync-key"
          aria-label={revealed ? "연결 키" : "가려진 연결 키"}
        >
          {lines.map((line, index) => (
            <span key={index}>{line}</span>
          ))}
        </code>
        <small>
          이 키를 아는 사람은 방문 기록을 모두 읽고 지울 수 있습니다. 다른
          태블릿을 연결할 때만 보여 주고, 사진으로 찍거나 메신저에 올리지
          마세요.
        </small>
      </div>

      <div className="panel-actions">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            if (revealed) setRevealed(false);
            // 연결 키를 알면 다른 기기에서 기록 전체를 계속 읽고 지울 수 있다. 보여 주기 전에 PIN 을 다시 확인한다.
            else
              requirePin("연결 키를 보려면 PIN을 한 번 더 입력해 주세요.", () =>
                setRevealed(true),
              );
          }}
        >
          <Icon name={revealed ? "lock" : "key"} size={22} />
          {revealed ? "키 가리기" : "키 보기"}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => setConfirmLeave(true)}
        >
          <Icon name="x" size={22} />
          연결 끊기
        </button>
      </div>

      {confirmLeave && (
        <ConfirmDialog
          tone="neutral"
          title="시트 연결을 끊을까요?"
          message={
            status !== null && status.pending > 0
              ? `아직 시트로 보내지 못한 변경이 ${status.pending}건 있습니다. 끊으면 전해지지 않습니다. 기록은 이 태블릿에 그대로 남습니다.`
              : "이 태블릿의 기록은 그대로 남고, 시트와는 더 맞추지 않습니다. 연결 키는 이 태블릿에서 지워지므로, 다시 연결하려면 다른 태블릿에서 키를 보고 입력해야 합니다."
          }
          confirmLabel="연결 끊기"
          onConfirm={leave}
          onCancel={() => setConfirmLeave(false)}
        />
      )}
    </section>
  );
}

/** 연결 상태를 관리자가 읽을 문장으로 바꾼다. */
function describe(
  link: LinkState,
  status: SyncStatus | null,
): { tone: "ok" | "warn" | "busy"; icon: IconName; text: string } {
  const pending = status?.pending ?? 0;
  const waiting = pending > 0 ? ` 보낼 변경 ${pending}건.` : "";
  const synced = status?.lastSyncedAt
    ? `${formatClock(status.lastSyncedAt)}에 시트와 맞춤`
    : "모든 변경이 전해졌습니다";
  switch (link) {
    case "online":
      return {
        tone: "ok",
        icon: "shield",
        text:
          pending > 0
            ? `연결됨 · 변경 ${pending}건을 보내는 중입니다.`
            : `연결됨 · ${synced}`,
      };
    case "offline":
      return {
        tone: "warn",
        icon: "alert",
        text: `시트와 끊겼습니다. 입장·퇴장은 이 태블릿에 저장되고, 다시 이어지면 자동으로 전해집니다.${waiting}`,
      };
    case "denied":
      return {
        tone: "warn",
        icon: "alert",
        text: `시트가 이 연결 키를 받아 주지 않습니다. 기록은 이 태블릿에 그대로 있습니다.${waiting}`,
      };
    default:
      return { tone: "busy", icon: "clock", text: "시트에 연결하는 중입니다…" };
  }
}

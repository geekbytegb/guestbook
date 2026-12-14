import { useEffect, useRef, useState, type FormEvent } from "react";
import { MIN_PASSWORD_LENGTH, passwordProblem } from "../backupLock.ts";

interface Props {
  /** lock: 백업을 저장하며 암호를 정한다. unlock: 암호가 걸린 백업을 연다. */
  mode: "lock" | "unlock";
  busy: boolean;
  /** 바깥에서 알려 주는 오류. (예: 암호가 맞지 않음) */
  error: string | null;
  onSubmit: (password: string) => void;
  /** lock 에서만: 암호를 걸지 않고 저장한다. */
  onSkip?: () => void;
  onCancel: () => void;
}

const FOCUSABLE = "input:not([disabled]), button:not([disabled])";

/** 백업 파일의 암호를 정하거나 입력받는 대화상자. */
export default function PasswordDialog({
  mode,
  busy,
  error,
  onSubmit,
  onSkip,
  onCancel,
}: Props) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const dialogRef = useRef<HTMLFormElement>(null);
  const firstRef = useRef<HTMLInputElement>(null);
  const locking = mode === "lock";

  useEffect(() => {
    // 대화상자가 닫히면 열기 전에 누른 버튼으로 초점을 돌려준다.
    const previous = document.activeElement;
    firstRef.current?.focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        event.stopPropagation();
        onCancel();
      } else if (event.key === "Tab") {
        // 초점이 대화상자 밖으로 나가지 않게 안에서만 돈다.
        const items = [
          ...(dialogRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ??
            []),
        ];
        if (items.length === 0) return;
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.shiftKey
          ? index <= 0
            ? items.length - 1
            : index - 1
          : index === items.length - 1
            ? 0
            : index + 1;
        event.preventDefault();
        items[next]?.focus();
      }
    };
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, [busy, onCancel]);

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const weak = locking ? passwordProblem(password) : null;
    if (weak) {
      setProblem(weak);
      return;
    }
    if (locking && password !== repeat) {
      setProblem("두 번 입력한 암호가 다릅니다.");
      return;
    }
    if (!locking && password === "") {
      setProblem("암호를 입력해 주세요.");
      return;
    }
    setProblem(null);
    onSubmit(password);
  }

  const shown = problem ?? error;
  return (
    <div className="dialog-backdrop">
      <form
        ref={dialogRef}
        className="dialog dialog-form"
        role="dialog"
        aria-modal="true"
        aria-labelledby="password-title"
        aria-describedby="password-message"
        onSubmit={handleSubmit}
        noValidate
      >
        <h2 id="password-title">
          {locking ? "백업 파일에 암호를 걸까요?" : "암호가 걸린 백업입니다"}
        </h2>
        <p id="password-message">
          {locking
            ? "백업 파일에는 방문자의 이름·소속·한마디·손글씨가 모두 들어 있습니다. 암호를 걸면 파일을 가진 사람도 암호 없이는 열 수 없습니다. 암호를 잊으면 누구도 복구할 수 없으니 꼭 기억해 두세요."
            : "이 백업을 저장할 때 정한 암호를 입력해 주세요."}
        </p>
        <label className="field">
          <span className="field-label">
            암호
            {locking && (
              <small>{MIN_PASSWORD_LENGTH}자 이상 · 길수록 안전합니다</small>
            )}
          </span>
          <input
            ref={firstRef}
            className="input"
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setProblem(null);
            }}
            autoComplete={locking ? "new-password" : "off"}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={busy}
            aria-invalid={shown !== null}
          />
        </label>
        {locking && (
          <label className="field">
            <span className="field-label">암호 다시 입력</span>
            <input
              className="input"
              type="password"
              value={repeat}
              onChange={(event) => {
                setRepeat(event.target.value);
                setProblem(null);
              }}
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
            />
          </label>
        )}
        {shown && (
          <span className="field-error" role="alert">
            {shown}
          </span>
        )}
        <div className="dialog-actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={onCancel}
            disabled={busy}
          >
            취소
          </button>
          {locking && onSkip && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={onSkip}
              disabled={busy}
            >
              암호 없이 저장
            </button>
          )}
          <button type="submit" className="btn btn-light" disabled={busy}>
            {busy ? "처리 중…" : locking ? "암호 걸어 저장" : "열기"}
          </button>
        </div>
      </form>
    </div>
  );
}

import { useRef, useState } from "react";
import Icon from "./Icon.tsx";

interface Props {
  admin: boolean;
  busy: boolean;
  value: string;
  onChange: (value: string) => void;
}

export default function AccessField({ admin, busy, value, onChange }: Props) {
  const [numeric, setNumeric] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  function press(key: string) {
    if (busy) return;
    if (key === "Backspace") onChange(value.slice(0, -1));
    else if (key === "Clear") onChange("");
    else if (/^\d$/.test(key) && value.length < 256) onChange(value + key);
  }
  return (
    <div
      className="access-field"
      onKeyDown={(event) => {
        if (!numeric || event.ctrlKey || event.metaKey || event.altKey) return;
        if (/^\d$/.test(event.key) || event.key === "Backspace") {
          event.preventDefault();
          press(event.key);
        }
      }}
    >
      <div className="access-label">
        <label htmlFor="access">{admin ? "관리자" : "키오스크"} 비밀번호</label>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!numeric && /\D/.test(value)) onChange("");
            setNumeric(!numeric);
            if (numeric) requestAnimationFrame(() => input.current?.focus());
          }}
        >
          {numeric ? "문자 입력" : "숫자 키패드"}
        </button>
      </div>
      <div className="ws-field">
        <Icon name="lock" size={21} />
        <input
          id="access"
          ref={input}
          type="password"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          autoFocus
          disabled={busy}
          readOnly={numeric}
          inputMode={numeric ? "none" : "text"}
          placeholder="비밀번호를 입력하세요"
          value={value}
          maxLength={256}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      {numeric && (
        <div className="access-keys" role="group" aria-label="숫자 키패드">
          {[
            "1",
            "2",
            "3",
            "4",
            "5",
            "6",
            "7",
            "8",
            "9",
            "Clear",
            "0",
            "Backspace",
          ].map((key) => (
            <button
              key={key}
              className={key.length === 1 ? "pin-key" : "pin-key pin-key-text"}
              type="button"
              aria-label={key === "Backspace" ? "한 자리 지우기" : undefined}
              disabled={busy || (!value && key.length > 1)}
              onClick={() => press(key)}
            >
              {key === "Backspace" ? (
                <Icon name="backspace" size={24} />
              ) : key === "Clear" ? (
                "전체 삭제"
              ) : (
                key
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

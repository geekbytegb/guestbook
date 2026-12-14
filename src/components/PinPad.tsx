import { useEffect, useState } from "react";
import { PIN_LENGTH } from "../pin.ts";
import Icon from "./Icon.tsx";

interface Props {
  title: string;
  description: string;
  error?: string | null;
  disabled?: boolean;
  /** 입력받을 자릿수. (예전 버전에서 정한 PIN 은 4자리다.) */
  length?: number;
  /** 다른 화면 위에 덧씌워 띄운다. (화면 전체를 차지하는 main 대신 div 로 그린다.) */
  embedded?: boolean;
  /** PIN 자릿수가 모두 입력되면 호출된다. */
  onSubmit: (pin: string) => void;
  onCancel: () => void;
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export default function PinPad({
  title,
  description,
  error,
  disabled = false,
  length = PIN_LENGTH,
  embedded = false,
  onSubmit,
  onCancel,
}: Props) {
  const Screen = embedded ? "div" : "main";
  const [digits, setDigits] = useState("");

  function press(digit: string) {
    if (disabled) return;
    const next = digits + digit;
    if (next.length >= length) {
      setDigits("");
      onSubmit(next);
    } else {
      setDigits(next);
    }
  }

  function erase() {
    setDigits((value) => value.slice(0, -1));
  }

  // 키보드가 연결된 환경에서도 입력할 수 있게 한다.
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (/^\d$/.test(event.key)) press(event.key);
      else if (event.key === "Backspace") erase();
      else if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  });

  return (
    <Screen className="screen pin-screen">
      <div className="pin-card">
        <div className="pin-badge" aria-hidden="true">
          <Icon name="lock" size={28} />
        </div>
        <h1 className="pin-title">{title}</h1>
        <p className="pin-description">{description}</p>

        {/* 입력한 숫자는 화면에 표시하지 않고 자릿수만 점으로 보여 준다. */}
        <div
          className={error ? "pin-dots shake" : "pin-dots"}
          key={error ?? "ok"}
          role="img"
          aria-label={`${length}자리 중 ${digits.length}자리 입력됨`}
        >
          {Array.from({ length }, (_, index) => (
            <span
              key={index}
              className={index < digits.length ? "pin-dot filled" : "pin-dot"}
            />
          ))}
        </div>
        <p className="pin-error" role="alert">
          {error}
        </p>

        <div className="pin-keys">
          {KEYS.map((key) => (
            <button
              key={key}
              type="button"
              className="pin-key"
              disabled={disabled}
              onClick={() => press(key)}
            >
              {key}
            </button>
          ))}
          <button
            type="button"
            className="pin-key pin-key-text"
            onClick={onCancel}
          >
            닫기
          </button>
          <button
            type="button"
            className="pin-key"
            disabled={disabled}
            onClick={() => press("0")}
          >
            0
          </button>
          <button
            type="button"
            className="pin-key pin-key-text"
            disabled={disabled || digits.length === 0}
            onClick={erase}
            aria-label="한 자리 지우기"
          >
            <Icon name="backspace" size={30} />
          </button>
        </div>
      </div>
    </Screen>
  );
}

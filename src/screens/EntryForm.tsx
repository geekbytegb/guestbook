import {
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import ConfirmDialog from "../components/ConfirmDialog.tsx";
import Icon from "../components/Icon.tsx";
import SignaturePad, {
  type SignaturePadHandle,
} from "../components/SignaturePad.tsx";
import {
  findByName,
  isInside,
  LIMITS,
  normalizeDraft,
  validateDraft,
} from "../entries.ts";
import type { Entry, EntryDraft, Settings } from "../types.ts";

interface Props {
  settings: Settings;
  /** 이미 입장 중인 이름인지 확인하는 데 쓴다. */
  entries: Entry[];
  onSubmit: (draft: EntryDraft) => Promise<void>;
  onCancel: () => void;
}

/** 작성한 내용이 다른 방문자에게 어떻게 보이는지 알려 주는 문구. */
function privacyNote(settings: Settings): string {
  if (!settings.showWall) {
    return "작성한 내용은 다른 방문자에게 보이지 않고, 행사 방문 기록으로만 사용됩니다.";
  }
  const shown = [
    settings.maskNames ? "이름 일부(홍*동)" : "이름",
    settings.showAffiliation ? "소속" : "",
    "한마디",
    "손글씨",
  ].filter(Boolean);
  return `방명록 화면에 표시되는 내용: ${shown.join(" · ")}`;
}

export default function EntryForm({
  settings,
  entries,
  onSubmit,
  onCancel,
}: Props) {
  const [name, setName] = useState("");
  const [affiliation, setAffiliation] = useState("");
  const [message, setMessage] = useState("");
  const [hasDrawing, setHasDrawing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  /** 같은 이름이 이미 입장 중일 때, 확인을 기다리는 입력 내용. */
  const [duplicate, setDuplicate] = useState<EntryDraft | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const affiliationRef = useRef<HTMLInputElement>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const padRef = useRef<SignaturePadHandle>(null);

  const dirty =
    hasDrawing || [name, affiliation, message].some((value) => value.trim());

  async function save(draft: EntryDraft) {
    setDuplicate(null);
    setError(null);
    setSaving(true);
    try {
      await onSubmit(draft);
    } catch {
      setError("저장하지 못했습니다. 다시 한 번 눌러 주세요.");
      setSaving(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const draft = normalizeDraft({
      name,
      affiliation,
      message,
      drawing: padRef.current?.toDataURL() ?? null,
    });
    const problem = validateDraft(draft);
    if (problem) {
      setError(problem);
      nameRef.current?.focus();
      return;
    }
    // 같은 이름으로 이미 입장 중이면, 퇴장하려던 것은 아닌지 한 번 묻는다.
    if (findByName(entries, draft.name).some(isInside)) {
      setDuplicate(draft);
      return;
    }
    void save(draft);
  }

  function handleBack() {
    // 쓰던 내용이 있으면 실수로 날리지 않게 한 번 더 묻는다.
    if (dirty && !saving) setConfirmLeave(true);
    else onCancel();
  }

  /** 화면 키보드의 엔터가 등록 버튼 대신 다음 칸으로 넘어가게 한다. */
  function focusOnEnter(next: RefObject<HTMLElement | null>) {
    return (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
      event.preventDefault();
      next.current?.focus();
    };
  }

  const nameInvalid = error !== null && !name.trim();

  return (
    <main className="screen form-screen">
      <header className="topbar">
        <button type="button" className="btn btn-ghost" onClick={handleBack}>
          <Icon name="arrow-left" size={22} />
          처음으로
        </button>
        <h1 className="topbar-title">입장 · 방문록 남기기</h1>
        <img
          className="topbar-logo"
          src="./logo-mark.png"
          alt=""
          draggable={false}
        />
      </header>

      <form className="entry-form" onSubmit={handleSubmit} noValidate>
        <div className="form-grid">
          <section className="form-card form-fields">
            <label className="field">
              <span className="field-label">
                이름 <em>필수</em>
              </span>
              <input
                ref={nameRef}
                className="input"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                onKeyDown={focusOnEnter(affiliationRef)}
                maxLength={LIMITS.name}
                placeholder="홍길동"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="next"
                aria-invalid={nameInvalid}
                aria-describedby={nameInvalid ? "name-error" : undefined}
              />
              {nameInvalid && (
                <span id="name-error" className="field-error">
                  {error}
                </span>
              )}
            </label>

            <label className="field">
              <span className="field-label">
                소속 <small>선택</small>
              </span>
              <input
                ref={affiliationRef}
                className="input"
                value={affiliation}
                onChange={(event) => setAffiliation(event.target.value)}
                onKeyDown={focusOnEnter(messageRef)}
                maxLength={LIMITS.affiliation}
                placeholder="학교 · 회사 · 동아리"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                enterKeyHint="next"
              />
            </label>

            <label className="field field-grow">
              <span className="field-label">
                한마디 <small>선택</small>
                <span className="field-count">
                  {message.length}/{LIMITS.message}
                </span>
              </span>
              <textarea
                ref={messageRef}
                className="input textarea"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                maxLength={LIMITS.message}
                rows={3}
                placeholder="응원이나 소감을 남겨 주세요"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </section>

          <section className="form-card form-card-pad">
            <div className="field">
              <span className="field-label">
                손글씨 · 그림 <small>선택</small>
              </span>
              <SignaturePad
                ref={padRef}
                onChange={(count) => setHasDrawing(count > 0)}
              />
            </div>
          </section>
        </div>

        <footer className="form-footer">
          <p className="form-note" role="status">
            {error && !nameInvalid ? (
              <span className="form-error">{error}</span>
            ) : (
              <>
                <Icon name="shield" size={20} />
                {privacyNote(settings)}
              </>
            )}
          </p>
          <button
            type="submit"
            className="btn btn-primary btn-xl"
            disabled={saving}
          >
            <Icon name="login" size={28} />
            {saving ? "저장 중…" : "입장 등록"}
          </button>
        </footer>
      </form>

      {duplicate && (
        <ConfirmDialog
          tone="neutral"
          title="이미 입장 중인 이름입니다"
          message={`${duplicate.name} 님은 입장 기록이 있고 아직 퇴장하지 않았습니다. 나가시는 길이라면 처음 화면의 ‘퇴장’을 눌러 주세요. 이름이 같은 다른 분이라면 그대로 입장하셔도 됩니다.`}
          confirmLabel="그대로 입장"
          cancelLabel="돌아가기"
          busy={saving}
          onConfirm={() => void save(duplicate)}
          onCancel={() => setDuplicate(null)}
        />
      )}

      {confirmLeave && (
        <ConfirmDialog
          tone="neutral"
          title="작성을 그만둘까요?"
          message="지금까지 쓴 내용은 저장되지 않고 지워집니다."
          confirmLabel="그만두기"
          cancelLabel="계속 작성"
          onConfirm={onCancel}
          onCancel={() => setConfirmLeave(false)}
        />
      )}
    </main>
  );
}

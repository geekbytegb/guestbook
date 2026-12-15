import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  lockBackup,
  readLockedBackup,
  unlockBackup,
  type LockedBackup,
} from "../backupLock.ts";
import ConfirmDialog from "../components/ConfirmDialog.tsx";
import Icon from "../components/Icon.tsx";
import PasswordDialog from "../components/PasswordDialog.tsx";
import PinPad from "../components/PinPad.tsx";
import { toCsv } from "../csv.ts";
import { saveFile } from "../download.ts";
import {
  countInside,
  countOnDay,
  parseBackup,
  serializeBackup,
} from "../entries.ts";
import { fileStamp, formatBytes, formatDateTime } from "../format.ts";
import { useInstallPrompt } from "../install.ts";
import {
  createPinRecord,
  isLegacyPin,
  isWeakPin,
  PIN_LENGTH,
  pinLength,
  verifyPin,
} from "../pin.ts";
import {
  afterFailure,
  formatWait,
  freshGuard,
  lockSecondsLeft,
  MAX_FAILURES,
  parseGuard,
  type PinGuard,
} from "../pinGuard.ts";
import { countUnsaved } from "../privacy.ts";
import { sanitizeSettings, SETTINGS_LIMITS } from "../settings.ts";
import type { LinkState, SyncStatus } from "../sync/types.ts";
import type { Entry, PinRecord, Settings } from "../types.ts";
import { playSound } from "../sound.ts";
import { checkForUpdate } from "../update.ts";
import AdminRecords from "./AdminRecords.tsx";
import AdminSync from "./AdminSync.tsx";

interface Props {
  settings: Settings;
  entries: Entry[];
  /** 다른 태블릿(입구·출구)과의 연결 상태. */
  link: LinkState;
  syncStatus: SyncStatus | null;
  onSettings: (next: Settings) => void;
  /** 기록들의 퇴장 시각을 바꾼다. (at 이 null 이면 퇴장 취소) */
  onCheckout: (ids: string[], at: number | null) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClear: () => Promise<void>;
  /** 새로 추가된 기록 수와, 퇴장 시각이 채워진 기록 수를 돌려준다. */
  onImport: (entries: Entry[]) => Promise<{ added: number; updated: number }>;
  onExit: () => void;
}

export default function Admin(props: Props) {
  const { settings, onSettings, onExit } = props;
  const [unlocked, setUnlocked] = useState(false);
  /** PIN 을 바꾸는 중: verify(지금 PIN 확인) → setup(새 PIN 정하기) */
  const [changingPin, setChangingPin] = useState<"verify" | "setup" | null>(
    null,
  );

  if (settings.pin && !unlocked) {
    return (
      <PinGate
        pin={settings.pin}
        onUnlock={() => setUnlocked(true)}
        onCancel={onExit}
      />
    );
  }
  // PIN 을 바꾸려면 지금 PIN 을 한 번 더 넣어야 한다.
  // (관리자 화면을 열어 둔 채 자리를 비운 사이에 다른 사람이 PIN 을 바꿔 버리지 못하게 한다.)
  if (settings.pin && changingPin === "verify") {
    return (
      <PinGate
        pin={settings.pin}
        title="지금 PIN 확인"
        purpose="PIN을 바꾸려면 지금 쓰는 PIN을 먼저 입력해 주세요."
        onUnlock={() => setChangingPin("setup")}
        onCancel={() => setChangingPin(null)}
      />
    );
  }
  // 예전 버전에서 정한 PIN(4자리)은 열고 난 뒤 바로 6자리 PIN 으로 바꾸게 한다.
  const upgrading = settings.pin !== null && isLegacyPin(settings.pin);
  if (!settings.pin || changingPin === "setup" || upgrading) {
    return (
      <PinSetup
        reason={!settings.pin ? "first" : upgrading ? "upgrade" : "change"}
        onDone={(pin) => {
          onSettings({ ...settings, pin });
          setUnlocked(true);
          setChangingPin(null);
        }}
        onCancel={changingPin ? () => setChangingPin(null) : onExit}
      />
    );
  }
  return <AdminPanel {...props} onChangePin={() => setChangingPin("verify")} />;
}

// ------------------------------------------------------------ PIN 설정

function PinSetup({
  reason,
  onDone,
  onCancel,
}: {
  /** first: 처음 정한다. change: 관리자가 바꾼다. upgrade: 예전 4자리 PIN 을 6자리로 바꾼다. */
  reason: "first" | "change" | "upgrade";
  onDone: (pin: PinRecord) => void;
  onCancel: () => void;
}) {
  const [firstPin, setFirstPin] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handle(pin: string) {
    if (saving) return;
    if (firstPin === null) {
      if (isWeakPin(pin)) {
        setError(
          "너무 쉬운 PIN입니다. 같은 숫자나 이어지는 숫자(123456)는 쓸 수 없습니다.",
        );
        return;
      }
      setFirstPin(pin);
      setError(null);
      return;
    }
    if (pin !== firstPin) {
      setFirstPin(null);
      setError("두 번 입력한 PIN이 다릅니다. 처음부터 다시 입력해 주세요.");
      return;
    }
    setSaving(true);
    try {
      onDone(await createPinRecord(pin));
    } catch {
      setFirstPin(null);
      setSaving(false);
      setError(
        "PIN을 저장하지 못했습니다. https 주소로 접속했는지 확인해 주세요.",
      );
    }
  }

  const confirming = firstPin !== null;
  return (
    <PinPad
      title={
        confirming
          ? "PIN 다시 입력"
          : reason === "first"
            ? "관리자 PIN 만들기"
            : "새 PIN 입력"
      }
      description={
        saving
          ? "PIN을 저장하는 중입니다…"
          : confirming
            ? "확인을 위해 같은 PIN을 한 번 더 입력해 주세요."
            : reason === "upgrade"
              ? `보안을 높이기 위해 PIN이 ${PIN_LENGTH}자리로 바뀌었습니다. 새로 쓸 숫자 ${PIN_LENGTH}자리를 정해 주세요.`
              : `관리자 화면을 잠글 숫자 ${PIN_LENGTH}자리를 정해 주세요.`
      }
      error={error}
      disabled={saving}
      onSubmit={(pin) => void handle(pin)}
      onCancel={onCancel}
    />
  );
}

// ------------------------------------------------------------ PIN 확인

const GUARD_KEY = "geekbyte-guestbook:pin-guard";

function loadGuard(): PinGuard {
  try {
    return parseGuard(
      JSON.parse(localStorage.getItem(GUARD_KEY) ?? "null"),
      Date.now(),
    );
  } catch {
    // 저장된 값이 깨졌으면 처음 상태로 본다.
    return freshGuard();
  }
}

/** 화면을 닫거나 새로고침해도 실패 횟수·잠금이 유지되도록 저장해 둔다. */
let guard = loadGuard();

function setGuard(next: PinGuard): void {
  guard = next;
  try {
    localStorage.setItem(GUARD_KEY, JSON.stringify(guard));
  } catch {
    // 저장하지 못해도 현재 화면에서는 잠금이 동작한다.
  }
}

function secondsUntilUnlock(): number {
  return lockSecondsLeft(guard, Date.now());
}

function PinGate({
  pin,
  title = "관리자 확인",
  purpose,
  embedded = false,
  onUnlock,
  onCancel,
}: {
  pin: PinRecord;
  title?: string;
  /** 왜 PIN 을 묻는지. (관리자 화면 안에서 한 번 더 확인받을 때 보여 준다.) */
  purpose?: string;
  /** 관리자 화면 위에 덧씌워 띄운다. */
  embedded?: boolean;
  onUnlock: () => void;
  onCancel: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(secondsUntilUnlock);
  const locked = secondsLeft > 0;

  useEffect(() => {
    if (!locked) return;
    const timer = window.setInterval(
      () => setSecondsLeft(secondsUntilUnlock()),
      250,
    );
    return () => window.clearInterval(timer);
  }, [locked]);

  async function handle(value: string) {
    if (checking || secondsUntilUnlock() > 0) return;
    setChecking(true);
    let ok = false;
    try {
      ok = await verifyPin(value, pin);
    } catch {
      ok = false;
    }
    setChecking(false);

    if (ok) {
      setGuard(freshGuard());
      onUnlock();
      return;
    }
    playSound("error");
    setGuard(afterFailure(guard, Date.now()));
    setSecondsLeft(secondsUntilUnlock());
    setError(
      guard.failures > 0
        ? `PIN이 올바르지 않습니다. (${guard.failures}/${MAX_FAILURES})`
        : null,
    );
  }

  return (
    <PinPad
      title={title}
      description={
        checking
          ? "확인하는 중입니다…"
          : (purpose ?? `관리자 PIN ${pinLength(pin)}자리를 입력해 주세요.`)
      }
      error={
        locked
          ? `여러 번 틀렸습니다. ${formatWait(secondsLeft)} 뒤에 다시 시도해 주세요.`
          : error
      }
      disabled={locked || checking}
      length={pinLength(pin)}
      embedded={embedded}
      onSubmit={(value) => void handle(value)}
      onCancel={onCancel}
    />
  );
}

// ------------------------------------------------------------ 기기 상태

interface DeviceStatus {
  /** 홈 화면에 설치한 앱으로 실행 중인지. */
  installed: boolean;
  /** 인터넷이 끊겨도 앱이 열리도록 캐시가 준비됐는지. */
  offlineReady: boolean;
  /** 브라우저가 저장 공간 정리 때 기록을 지우지 않기로 했는지. (알 수 없으면 null) */
  persisted: boolean | null;
  /** 이 앱이 쓰는 저장 용량(바이트). (알 수 없으면 null) */
  usage: number | null;
}

function readInstalled(): boolean {
  const standalone = window.matchMedia("(display-mode: standalone)").matches;
  // "전체 화면" 버튼으로 켠 전체 화면은 설치된 앱으로 치지 않는다.
  const fullscreenApp =
    window.matchMedia("(display-mode: fullscreen)").matches &&
    !document.fullscreenElement;
  const ios =
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return standalone || fullscreenApp || ios;
}

function useDeviceStatus(refreshKey: string): DeviceStatus | null {
  const [status, setStatus] = useState<DeviceStatus | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let persisted: boolean | null = null;
      let usage: number | null = null;
      try {
        persisted = (await navigator.storage?.persisted?.()) ?? null;
        usage = (await navigator.storage?.estimate?.())?.usage ?? null;
      } catch {
        // 지원하지 않는 브라우저에서는 "확인할 수 없음"으로 표시한다.
      }
      if (cancelled) return;
      setStatus({
        installed: readInstalled(),
        offlineReady:
          "serviceWorker" in navigator &&
          navigator.serviceWorker.controller !== null,
        persisted,
        usage,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey]);
  return status;
}

// ------------------------------------------------------------ 관리 화면

type Pending = { kind: "delete"; entry: Entry } | { kind: "clear" };
type Notice = { tone: "ok" | "error"; text: string };
/** 백업을 저장하며 암호를 정하는 중이거나, 암호가 걸린 백업을 열려는 중. */
type BackupDialog = { mode: "lock" } | { mode: "unlock"; locked: LockedBackup };

function AdminPanel({
  settings,
  entries,
  link,
  syncStatus,
  onSettings,
  onCheckout,
  onDelete,
  onClear,
  onImport,
  onExit,
  onChangePin,
}: Props & { onChangePin: () => void }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [backupDialog, setBackupDialog] = useState<BackupDialog | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [title, setTitle] = useState(settings.title);
  const [subtitle, setSubtitle] = useState(settings.subtitle);
  const fileRef = useRef<HTMLInputElement>(null);
  const install = useInstallPrompt();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  /**
   * PIN 을 한 번 더 확인받는 중인 작업.
   * 관리자 화면을 열어 둔 채 자리를 비운 사이에 다른 사람이 할 수 있으면 안 되는 일에 쓴다:
   * 연결 키 보기(다른 기기에서 기록 전체를 계속 읽고 지울 수 있게 된다)와 전체 삭제(모든 태블릿에서 지워진다).
   */
  const [reauth, setReauth] = useState<{
    purpose: string;
    then: () => void;
  } | null>(null);
  const requirePin = (purpose: string, then: () => void) =>
    setReauth({ purpose, then });
  const [installs, setInstalls] = useState(0);
  // 기록 수가 바뀌거나 앱을 설치하면 기기 상태(용량·실행 방식)를 다시 읽는다.
  const device = useDeviceStatus(`${entries.length}:${installs}`);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const todayCount = countOnDay(entries, new Date());
  const insideCount = countInside(entries);
  const unsaved = countUnsaved(entries, settings.lastBackupAt);
  const textsChanged =
    title !== settings.title || subtitle !== settings.subtitle;

  const ok = (text: string) => setNotice({ tone: "ok", text });
  const fail = (text: string) => setNotice({ tone: "error", text });

  async function exportCsv() {
    try {
      const saved = await saveFile(
        `guestbook-${fileStamp(new Date())}.csv`,
        "text/csv;charset=utf-8",
        toCsv(entries),
      );
      if (saved) ok(`CSV로 ${entries.length}건을 내보냈습니다.`);
      else fail("CSV 내보내기를 취소했습니다.");
    } catch {
      fail("CSV 파일을 내보내지 못했습니다.");
    }
  }

  function closeBackupDialog() {
    setBackupDialog(null);
    setDialogBusy(false);
    setDialogError(null);
  }

  /** 백업 파일을 저장한다. password 를 주면 그 암호로 잠근다. */
  async function exportBackup(password: string | null) {
    setDialogBusy(true);
    try {
      const plain = serializeBackup(entries, settings.title);
      const saved = await saveFile(
        `guestbook-backup-${fileStamp(new Date())}${password === null ? "" : "-locked"}.json`,
        "application/json",
        password === null ? plain : await lockBackup(plain, password),
      );
      closeBackupDialog();
      if (!saved) {
        fail("백업을 취소했습니다.");
        return;
      }
      onSettings({ ...settings, lastBackupAt: Date.now() });
      ok(
        `${password === null ? "백업 파일로" : "암호를 건 백업 파일로"} ${entries.length}건을 내보냈습니다. 파일이 저장됐는지 확인해 주세요.`,
      );
    } catch {
      closeBackupDialog();
      fail("백업 파일을 내보내지 못했습니다.");
    }
  }

  function importFailed(error: unknown) {
    fail(
      error instanceof Error && error.message
        ? `불러오지 못했습니다. ${error.message}`
        : "불러오지 못했습니다.",
    );
  }

  /** 백업 내용(암호가 걸려 있었다면 푼 뒤의 내용)을 기록에 합친다. */
  async function importText(text: string) {
    const { entries: incoming, skipped } = parseBackup(text);
    const { added, updated } = await onImport(incoming);
    const duplicated = incoming.length - added - updated;
    const details = [
      duplicated > 0 ? `이미 있는 기록 ${duplicated}건` : "",
      skipped > 0 ? `읽을 수 없는 기록 ${skipped}건` : "",
    ].filter(Boolean);
    ok(
      `${added}건을 불러왔습니다.` +
        (updated > 0 ? ` ${updated}건은 퇴장 시각을 채웠습니다.` : "") +
        (details.length > 0 ? ` (${details.join(", ")} 제외)` : ""),
    );
  }

  async function importBackup(file: File) {
    setBusy(true);
    try {
      const text = await file.text();
      const locked = readLockedBackup(text);
      // 암호가 걸린 백업이면 암호를 물어본 뒤에 이어서 불러온다.
      if (locked) setBackupDialog({ mode: "unlock", locked });
      else await importText(text);
    } catch (error) {
      importFailed(error);
    } finally {
      setBusy(false);
    }
  }

  async function unlockAndImport(locked: LockedBackup, password: string) {
    setDialogBusy(true);
    setDialogError(null);
    let text: string;
    try {
      text = await unlockBackup(locked, password);
    } catch (error) {
      // 암호가 틀렸으면 대화상자를 닫지 않고 다시 입력받는다.
      setDialogBusy(false);
      setDialogError(
        error instanceof Error ? error.message : "백업을 열지 못했습니다.",
      );
      return;
    }
    closeBackupDialog();
    setBusy(true);
    try {
      await importText(text);
    } catch (error) {
      importFailed(error);
    } finally {
      setBusy(false);
    }
  }

  async function confirmPending() {
    if (!pending) return;
    setBusy(true);
    try {
      if (pending.kind === "delete") {
        await onDelete(pending.entry.id);
        ok(`${pending.entry.name} 님의 기록을 삭제했습니다.`);
      } else {
        await onClear();
        ok("모든 기록을 삭제했습니다.");
      }
    } catch {
      fail("삭제하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setBusy(false);
      setPending(null);
    }
  }

  function saveTexts(event: FormEvent) {
    event.preventDefault();
    const next = sanitizeSettings({ ...settings, title, subtitle });
    onSettings(next);
    setTitle(next.title);
    setSubtitle(next.subtitle);
    ok("화면 문구를 저장했습니다.");
  }

  async function installApp() {
    if (!install) return;
    try {
      if (await install()) {
        setInstalls((count) => count + 1);
        ok("앱으로 설치했습니다. 홈 화면의 아이콘으로 실행해 주세요.");
      }
    } catch {
      fail(
        "설치하지 못했습니다. 브라우저 메뉴의 ‘홈 화면에 추가’를 써 주세요.",
      );
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      fail(
        "이 브라우저는 전체 화면을 지원하지 않습니다. 홈 화면에 추가해 사용해 주세요.",
      );
    }
  }

  async function updateNow() {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const result = await checkForUpdate();
      if (result === "updated") {
        // 실제 적용(새로고침)은 첫 화면으로 나갔을 때 한다. (App.tsx 의 useAppUpdate)
        ok("새 버전을 받았습니다. ‘잠그고 나가기’로 나가면 바로 적용됩니다.");
      } else if (result === "latest") {
        ok("이미 최신 버전입니다.");
      } else {
        fail(
          "이 주소에서는 업데이트를 확인할 수 없습니다. 배포된 https 주소로 열어 주세요.",
        );
      }
    } catch {
      fail("업데이트를 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.");
    } finally {
      setCheckingUpdate(false);
    }
  }

  return (
    <main className="screen admin">
      <header className="topbar topbar-sticky">
        <button type="button" className="btn btn-ghost" onClick={onExit}>
          <Icon name="lock" size={22} />
          잠그고 나가기
        </button>
        <h1 className="topbar-title">관리자</h1>
      </header>

      <section className="stats" aria-label="요약">
        <div className={insideCount > 0 ? "stat stat-live" : "stat"}>
          <span>지금 입장 중</span>
          <strong>{insideCount.toLocaleString("ko-KR")}</strong>
        </div>
        <div className="stat">
          <span>오늘 입장</span>
          <strong>{todayCount.toLocaleString("ko-KR")}</strong>
        </div>
        <div className="stat">
          <span>전체 방문</span>
          <strong>{entries.length.toLocaleString("ko-KR")}</strong>
        </div>
        <div className={unsaved > 0 ? "stat stat-warn" : "stat"}>
          <span>백업 안 된 기록</span>
          <strong>{unsaved.toLocaleString("ko-KR")}</strong>
        </div>
      </section>

      <section className="panel">
        <h2>
          <Icon name="download" size={22} />
          내보내기 · 백업
        </h2>
        <p className="panel-help">
          방문 기록의 원본은 이 태블릿 안에 있습니다. 행사가 끝나면 꼭 백업
          파일을 저장해 두세요. CSV는 엑셀용 명단이고, 백업(JSON)에는 손글씨까지
          모두 들어 있습니다. 백업은 저장할 때 암호를 걸 수 있습니다. CSV는
          엑셀에서 바로 열 수 있도록 암호 없이 저장되니 다룰 때 주의해 주세요.
        </p>
        <p className={unsaved > 0 ? "backup-state warn" : "backup-state"}>
          <Icon name={unsaved > 0 ? "alert" : "shield"} size={20} />
          {settings.lastBackupAt
            ? `마지막 백업 ${formatDateTime(settings.lastBackupAt)}`
            : "아직 백업한 적이 없습니다"}
          {unsaved > 0 && ` · 백업하지 않은 기록 ${unsaved}건`}
        </p>
        <div className="panel-actions">
          <button
            type="button"
            className="btn btn-light"
            onClick={() => setBackupDialog({ mode: "lock" })}
            disabled={entries.length === 0}
          >
            <Icon name="download" size={22} />
            백업 저장 (JSON)
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void exportCsv()}
            disabled={entries.length === 0}
          >
            <Icon name="file" size={22} />
            CSV 내보내기
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => fileRef.current?.click()}
            disabled={busy}
          >
            <Icon name="upload" size={22} />
            백업 불러오기
          </button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importBackup(file);
            }}
          />
        </div>
      </section>

      <AdminRecords
        entries={entries}
        onCheckout={onCheckout}
        onDelete={(entry) => setPending({ kind: "delete", entry })}
        onNotice={(tone, text) => setNotice({ tone, text })}
      />

      <AdminSync
        code={settings.syncCode}
        link={link}
        status={syncStatus}
        onCode={(code) => onSettings({ ...settings, syncCode: code })}
        requirePin={requirePin}
        onNotice={(tone, text) => setNotice({ tone, text })}
      />

      <section className="panel">
        <h2>화면 문구</h2>
        <form className="settings-form" onSubmit={saveTexts}>
          <label className="field">
            <span className="field-label">행사 이름</span>
            <input
              className="input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={SETTINGS_LIMITS.title}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span className="field-label">안내 문구</span>
            <input
              className="input"
              value={subtitle}
              onChange={(event) => setSubtitle(event.target.value)}
              maxLength={SETTINGS_LIMITS.subtitle}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button
            type="submit"
            className="btn btn-light"
            disabled={!textsChanged}
          >
            문구 저장
          </button>
        </form>
      </section>

      <section className="panel">
        <h2>
          <Icon name="shield" size={22} />
          가리기 · 공개 범위
        </h2>
        <p className="panel-help">
          방문자에게 보이는 화면(첫 화면 · 방명록)에만 적용됩니다. 관리자 화면과
          내보낸 파일에는 항상 전체 내용이 들어갑니다.
        </p>
        <div className="toggles">
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.maskNames}
              onChange={(event) =>
                onSettings({ ...settings, maskNames: event.target.checked })
              }
            />
            <span>
              이름 일부 가리기
              <small>홍길동 → 홍*동 으로 표시합니다.</small>
            </span>
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.showAffiliation}
              onChange={(event) =>
                onSettings({
                  ...settings,
                  showAffiliation: event.target.checked,
                })
              }
            />
            <span>
              소속 표시
              <small>끄면 방명록에 소속이 나오지 않습니다.</small>
            </span>
          </label>
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.showWall}
              onChange={(event) =>
                onSettings({ ...settings, showWall: event.target.checked })
              }
            />
            <span>
              방명록 화면 공개
              <small>
                끄면 다른 사람이 남긴 글을 방문자가 전혀 볼 수 없습니다.
              </small>
            </span>
          </label>
        </div>
      </section>

      <section className="panel">
        <h2>소리</h2>
        <div className="toggles">
          <label className="toggle">
            <input
              type="checkbox"
              checked={settings.sound}
              onChange={(event) =>
                onSettings({ ...settings, sound: event.target.checked })
              }
            />
            <span>
              누르는 소리
              <small>
                버튼을 누를 때와 입장·퇴장을 마쳤을 때 소리가 납니다. 크기는
                태블릿의 음량을 따르고, iPad는 무음 스위치가 켜져 있으면 나지
                않습니다.
              </small>
            </span>
          </label>
        </div>
      </section>

      <section className="panel">
        <h2>기기 · 앱</h2>
        <dl className="status">
          <div>
            <dt>실행 방식</dt>
            <dd>
              {device === null
                ? "확인 중…"
                : device.installed
                  ? "홈 화면 앱"
                  : install
                    ? "브라우저 탭 — 아래 ‘앱으로 설치’를 누르면 주소창 없이 열립니다"
                    : "브라우저 탭 — 브라우저 메뉴의 ‘홈 화면에 추가’로 설치하면 주소창 없이 열립니다"}
            </dd>
          </div>
          <div>
            <dt>오프라인 사용</dt>
            <dd>
              {device === null
                ? "확인 중…"
                : device.offlineReady
                  ? "준비됨 — 인터넷이 끊겨도 열립니다"
                  : "준비 안 됨 — https 주소로 한 번 더 열어 주세요"}
            </dd>
          </div>
          <div>
            <dt>기록 보호</dt>
            <dd>
              {device === null
                ? "확인 중…"
                : device.persisted === true
                  ? "브라우저가 임의로 지우지 않습니다"
                  : device.persisted === false
                    ? "저장 공간이 부족하면 브라우저가 지울 수 있습니다 — 백업을 자주 저장하세요"
                    : "확인할 수 없습니다 — 백업을 자주 저장하세요"}
            </dd>
          </div>
          <div>
            <dt>사용 용량</dt>
            <dd>
              {device === null
                ? "확인 중…"
                : device.usage === null
                  ? "확인할 수 없습니다"
                  : formatBytes(device.usage)}
            </dd>
          </div>
          <div>
            <dt>앱 버전</dt>
            <dd>{__APP_VERSION__}</dd>
          </div>
        </dl>
        <p className="panel-help">
          PIN을 정한 뒤에는 첫 화면에 관리자 버튼이 보이지 않습니다. 첫 화면의
          로고를 1초 넘게 길게 누르면 이 화면이 열립니다.
        </p>
        <div className="panel-actions">
          {install && (
            <button
              type="button"
              className="btn btn-light"
              onClick={() => void installApp()}
            >
              <Icon name="download" size={22} />
              앱으로 설치
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void toggleFullscreen()}
          >
            <Icon name="maximize" size={22} />
            전체 화면 켜기/끄기
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void updateNow()}
            disabled={checkingUpdate}
          >
            <Icon name="download" size={22} />
            {checkingUpdate ? "확인하는 중…" : "업데이트 확인"}
          </button>
          <button type="button" className="btn btn-ghost" onClick={onChangePin}>
            <Icon name="lock" size={22} />
            관리자 PIN 변경
          </button>
        </div>
      </section>

      <section className="panel panel-danger">
        <h2>기록 전체 삭제</h2>
        <p className="panel-help">
          리허설 기록을 비울 때 사용합니다. 삭제한 기록은 백업 파일이 없으면
          되살릴 수 없습니다.
        </p>
        <div className="panel-actions">
          <button
            type="button"
            className="btn btn-danger"
            onClick={() =>
              requirePin(
                "기록을 모두 삭제하려면 PIN을 한 번 더 입력해 주세요.",
                () => setPending({ kind: "clear" }),
              )
            }
            disabled={entries.length === 0}
          >
            <Icon name="trash" size={22} />
            전체 삭제
          </button>
        </div>
      </section>

      {notice && (
        <p className={`toast toast-${notice.tone}`} role="status">
          {notice.text}
        </p>
      )}

      {backupDialog?.mode === "lock" && (
        <PasswordDialog
          mode="lock"
          busy={dialogBusy}
          error={dialogError}
          onSubmit={(password) => void exportBackup(password)}
          onSkip={() => void exportBackup(null)}
          onCancel={closeBackupDialog}
        />
      )}
      {backupDialog?.mode === "unlock" && (
        <PasswordDialog
          mode="unlock"
          busy={dialogBusy}
          error={dialogError}
          onSubmit={(password) =>
            void unlockAndImport(backupDialog.locked, password)
          }
          onCancel={closeBackupDialog}
        />
      )}

      {pending && (
        <ConfirmDialog
          title={
            pending.kind === "delete"
              ? "기록을 삭제할까요?"
              : "모두 삭제할까요?"
          }
          message={
            (pending.kind === "delete"
              ? `${pending.entry.name} 님의 방문 기록을 삭제합니다. 되돌릴 수 없습니다.`
              : unsaved > 0
                ? `방문 기록 ${entries.length}건을 모두 삭제합니다. 그중 ${unsaved}건은 아직 백업하지 않았습니다. 되돌릴 수 없습니다.`
                : `방문 기록 ${entries.length}건을 모두 삭제합니다. 백업 파일이 없으면 되돌릴 수 없습니다.`) +
            // 연결해 쓰는 중이면 이 태블릿만의 일이 아니라는 것을 알린다.
            (link === "off" ? "" : " 연결된 다른 태블릿에서도 함께 삭제됩니다.")
          }
          confirmLabel={pending.kind === "delete" ? "삭제" : "전체 삭제"}
          busy={busy}
          onConfirm={() => void confirmPending()}
          onCancel={() => setPending(null)}
        />
      )}

      {reauth && settings.pin && (
        <div
          className="pin-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="관리자 PIN 확인"
        >
          <PinGate
            pin={settings.pin}
            title="PIN 확인"
            purpose={reauth.purpose}
            embedded
            onUnlock={() => {
              const { then } = reauth;
              setReauth(null);
              then();
            }}
            onCancel={() => setReauth(null)}
          />
        </div>
      )}
    </main>
  );
}

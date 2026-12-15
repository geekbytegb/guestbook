import { useCallback, useEffect, useState } from "react";
import IdlePrompt from "./components/IdlePrompt.tsx";
import Snowfall from "./components/Snowfall.tsx";
import { clearEntries, deleteEntries, listEntries, saveEntries } from "./db.ts";
import { createEntry, planImport, withCheckout } from "./entries.ts";
import { useAppUpdate, useIdle, useWakeLock } from "./hooks.ts";
import { syncAvailable } from "./sync/config.ts";
import type { EntriesChange, LinkState } from "./sync/types.ts";
import { useSync } from "./sync/useSync.ts";
import Admin from "./screens/Admin.tsx";
import CheckOut from "./screens/CheckOut.tsx";
import Done from "./screens/Done.tsx";
import EntryForm from "./screens/EntryForm.tsx";
import Home from "./screens/Home.tsx";
import Wall from "./screens/Wall.tsx";
import { loadSettings, saveSettings } from "./settings.ts";
import { installPressSounds, playSound, setSoundEnabled } from "./sound.ts";
import type { Entry, EntryDraft, Settings } from "./types.ts";

type View = "home" | "form" | "checkout" | "done" | "wall" | "admin";
type IdleView = Exclude<View, "home" | "done">;

/** 방문자가 자리를 뜨면 다음 사람을 위해 첫 화면으로 돌아가는 시간. */
const VISITOR_IDLE_MS = 90_000;
/** 관리자 화면을 열어 둔 채 자리를 비우면 자동으로 잠그는 시간. */
const ADMIN_IDLE_MS = 180_000;
/** 돌아가기 전에 안내를 띄우는 시간. */
const IDLE_WARNING_MS = 15_000;

const IDLE_TEXT: Record<IdleView, [string, string]> = {
  form: [
    "아직 작성 중이신가요?",
    "화면을 누르지 않으면 처음 화면으로 돌아가고, 쓰던 내용은 지워집니다.",
  ],
  checkout: [
    "아직 계신가요?",
    "화면을 누르지 않으면 처음 화면으로 돌아갑니다.",
  ],
  wall: [
    "계속 보고 계신가요?",
    "화면을 누르지 않으면 처음 화면으로 돌아갑니다.",
  ],
  admin: [
    "관리자 화면을 잠글까요?",
    "화면을 누르지 않으면 자동으로 잠그고 처음 화면으로 돌아갑니다.",
  ],
};

/** 방금 끝난 입장 또는 퇴장. 완료 화면에 보여 준다. */
interface Finished {
  kind: "in" | "out";
  entry: Entry;
}

export default function App() {
  const [view, setView] = useState<View>("home");
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [finished, setFinished] = useState<Finished | null>(null);

  useEffect(() => {
    // 화면을 그렸다. (여기까지 오지 못하면 public/compat.js 가 안내 화면을 보여 준다.)
    window.__guestbookStarted?.();
    let cancelled = false;
    listEntries().then(
      (list) => {
        if (!cancelled) setEntries(list);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    // 브라우저가 저장 공간을 정리할 때 방문 기록을 지우지 않도록 요청한다.
    void navigator.storage?.persist?.().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const goHome = useCallback(() => setView("home"), []);
  const goForm = useCallback(() => setView("form"), []);
  const goCheckOut = useCallback(() => setView("checkout"), []);

  useWakeLock();
  // 버튼을 누를 때 소리를 낸다. (관리자 화면에서 끌 수 있다.)
  useEffect(() => installPressSounds(), []);
  useEffect(() => {
    setSoundEnabled(settings.sound);
  }, [settings.sound]);
  // 새 버전은 방문자가 쓰는 중이 아닐 때(첫 화면)만 적용한다.
  useAppUpdate(view === "home");

  // 완료 화면은 자체 카운트다운으로 돌아가므로 여기서는 다루지 않는다.
  const idleView = view !== "home" && view !== "done" ? view : null;
  const idleSeconds = useIdle(
    idleView !== null,
    view === "admin" ? ADMIN_IDLE_MS : VISITOR_IDLE_MS,
    goHome,
    IDLE_WARNING_MS,
  );

  /** 다른 태블릿에서 온 변경(새 입장·퇴장·삭제)을 화면의 목록에 반영한다. */
  const applyRemoteChange = useCallback((change: EntriesChange) => {
    setEntries((current) => {
      if (current === null) return current;
      const put = new Map(change.put.map((entry) => [entry.id, entry]));
      const removed = new Set(change.removed);
      return [
        ...current.filter(
          (entry) => !removed.has(entry.id) && !put.has(entry.id),
        ),
        ...put.values(),
      ].sort((a, b) => b.createdAt - a.createdAt);
    });
  }, []);

  // 기록을 다 읽은 뒤에 연결을 시작해야, 그 사이에 온 변경이 화면에서 빠지지 않는다.
  const { engine, status: syncStatus } = useSync(
    settings.syncCode,
    entries !== null,
    applyRemoteChange,
  );
  /** 다른 태블릿(입구·출구)과의 연결 상태. 연결해 쓰지 않으면 "off". */
  const link: LinkState =
    syncAvailable && settings.syncCode !== null
      ? (syncStatus?.state ?? "connecting")
      : "off";

  // 퇴장 화면을 열면 다음 확인 주기를 기다리지 않고, 입구 태블릿에서 방금 들어온 기록을 바로 받아 온다.
  useEffect(() => {
    if (view === "checkout") void engine?.tick();
  }, [view, engine]);

  /** 기록을 저장한다. 태블릿을 연결했으면 다른 태블릿에도 전해진다. */
  const persist = useCallback(
    (items: Entry[]) => (engine ? engine.save(items) : saveEntries(items)),
    [engine],
  );

  /** 기록을 지운다. 태블릿을 연결했으면 다른 태블릿에서도 지워진다. */
  const erase = useCallback(
    (ids: string[]) => (engine ? engine.remove(ids) : deleteEntries(ids)),
    [engine],
  );

  /** 입장: 새 기록을 만든다. */
  const handleCheckIn = useCallback(
    async (draft: EntryDraft) => {
      const entry = createEntry(draft);
      await persist([entry]);
      setEntries((current) => [entry, ...(current ?? [])]);
      setFinished({ kind: "in", entry });
      setView("done");
      playSound("in");
    },
    [persist],
  );

  /** 기록들의 퇴장 시각을 바꾼다. (at 이 null 이면 퇴장 취소) */
  const setCheckout = useCallback(
    async (ids: string[], at: number | null) => {
      const targets = new Set(ids);
      // 화면에 떠 있는 목록이 아니라 저장소의 최신 내용을 기준으로 바꾼다.
      const changed = (await listEntries())
        .filter((entry) => targets.has(entry.id))
        .map((entry) => withCheckout(entry, at));
      await persist(changed);
      const byId = new Map(changed.map((entry) => [entry.id, entry]));
      setEntries((current) =>
        (current ?? []).map((entry) => byId.get(entry.id) ?? entry),
      );
      return changed;
    },
    [persist],
  );

  /** 퇴장: 방문자가 자기 기록을 골라 퇴장한다. */
  const handleCheckOut = useCallback(
    async (id: string) => {
      const [entry] = await setCheckout([id], Date.now());
      if (!entry) throw new Error("입장 기록을 찾지 못했습니다.");
      setFinished({ kind: "out", entry });
      setView("done");
      playSound("out");
    },
    [setCheckout],
  );

  const handleAdminCheckout = useCallback(
    async (ids: string[], at: number | null) => {
      await setCheckout(ids, at);
    },
    [setCheckout],
  );

  const handleDelete = useCallback(
    async (id: string) => {
      await erase([id]);
      setEntries((current) => (current ?? []).filter((item) => item.id !== id));
    },
    [erase],
  );

  const handleClear = useCallback(async () => {
    if (engine) {
      // 연결 중에는 한 건씩 지운 것으로 적어야 다른 태블릿에서도 지워진다.
      await engine.remove((await listEntries()).map((entry) => entry.id));
    } else {
      await clearEntries();
    }
    setEntries([]);
  }, [engine]);

  const handleImport = useCallback(
    async (incoming: Entry[]) => {
      const plan = planImport(await listEntries(), incoming);
      await persist(plan.toSave);
      setEntries(await listEntries());
      return { added: plan.added, updated: plan.updated };
    },
    [persist],
  );

  const handleSettings = useCallback((next: Settings) => {
    setSettings(next);
    try {
      saveSettings(next);
    } catch (error) {
      console.error("설정을 저장하지 못했습니다.", error);
    }
  }, []);

  if (failed) {
    return (
      <main className="screen fatal">
        <img src="./logo-mark.png" alt="" draggable={false} />
        <h1>방문록 저장소를 열 수 없습니다</h1>
        <p>
          사생활 보호(시크릿) 모드에서는 기록을 저장할 수 없습니다. 일반 모드로
          다시 열어 주세요.
        </p>
        <button
          type="button"
          className="btn btn-light btn-xl"
          onClick={() => window.location.reload()}
        >
          다시 시도
        </button>
      </main>
    );
  }

  if (entries === null) {
    return (
      <main className="screen loading" aria-busy="true">
        <img src="./logo-mark.png" alt="Geek Byte 방문록을 여는 중" />
      </main>
    );
  }

  let screen;
  if (view === "form") {
    screen = (
      <EntryForm
        settings={settings}
        entries={entries}
        onSubmit={handleCheckIn}
        onCancel={goHome}
      />
    );
  } else if (view === "checkout") {
    screen = (
      <CheckOut
        settings={settings}
        entries={entries}
        link={link}
        onCheckOut={handleCheckOut}
        onCheckIn={goForm}
        onCancel={goHome}
      />
    );
  } else if (view === "done" && finished) {
    screen = (
      <Done
        kind={finished.kind}
        entry={finished.entry}
        count={entries.length}
        onHome={goHome}
      />
    );
  } else if (view === "wall" && settings.showWall) {
    screen = (
      <Wall
        settings={settings}
        entries={entries}
        onBack={goHome}
        onWrite={goForm}
      />
    );
  } else if (view === "admin") {
    screen = (
      <Admin
        settings={settings}
        entries={entries}
        link={link}
        syncStatus={syncStatus}
        onSettings={handleSettings}
        onCheckout={handleAdminCheckout}
        onDelete={handleDelete}
        onClear={handleClear}
        onImport={handleImport}
        onExit={goHome}
      />
    );
  } else {
    screen = (
      <Home
        settings={settings}
        entries={entries}
        link={link}
        onCheckIn={goForm}
        onCheckOut={goCheckOut}
        onWall={() => setView("wall")}
        onAdmin={() => setView("admin")}
      />
    );
  }

  // 눈은 쉬는 화면에만 내린다. (작성·관리 중에는 방해되지 않게 끈다.)
  const snowing = view === "home" || view === "done";

  return (
    <>
      {snowing && <Snowfall />}
      {screen}
      {idleView !== null && idleSeconds !== null && (
        <IdlePrompt
          secondsLeft={idleSeconds}
          title={IDLE_TEXT[idleView][0]}
          message={IDLE_TEXT[idleView][1]}
        />
      )}
    </>
  );
}

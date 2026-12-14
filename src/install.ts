import { useSyncExternalStore } from "react";

// 브라우저(Chrome·Edge·삼성 인터넷 등)가 "이 사이트는 앱으로 설치할 수 있다"고 알려 주면
// 그 신호를 붙잡아 두었다가 관리자 화면의 "앱으로 설치" 버튼에서 쓴다.
// iPad(Safari)는 이 신호를 보내지 않으므로 공유 메뉴의 "홈 화면에 추가"로 설치한다.

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let pending: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function setPending(event: InstallPromptEvent | null): void {
  pending = event;
  for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    // 브라우저가 제멋대로 설치 안내를 띄워 방문자 화면을 가리지 않게 한다.
    event.preventDefault();
    setPending(event as InstallPromptEvent);
  });
  window.addEventListener("appinstalled", () => setPending(null));
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 설치 창을 띄운다. 사용자가 설치를 수락하면 true. */
async function install(): Promise<boolean> {
  const event = pending;
  if (!event) return false;
  // 한 번 쓴 신호는 다시 쓸 수 없다.
  setPending(null);
  await event.prompt();
  return (await event.userChoice).outcome === "accepted";
}

/** 지금 앱으로 설치할 수 있으면 설치 함수를, 아니면 null 을 돌려준다. */
export function useInstallPrompt(): (() => Promise<boolean>) | null {
  const available = useSyncExternalStore(subscribe, () => pending !== null);
  return available ? install : null;
}

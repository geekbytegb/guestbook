import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

const ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "input",
  "wheel",
  "scroll",
] as const;

/**
 * active 인 동안 ms 만큼 아무 조작이 없으면 onIdle 을 한 번 호출한다.
 * warnMs 를 주면 끝나기 warnMs 전부터 남은 초를 돌려준다. (그 전에는 null)
 * 화면을 건드리면 처음부터 다시 센다.
 */
export function useIdle(
  active: boolean,
  ms: number,
  onIdle: () => void,
  warnMs = 0,
): number | null {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);

  useEffect(() => {
    if (!active) return;
    let deadline = Date.now() + ms;
    let fired = false;

    const tick = () => {
      if (fired) return;
      const left = deadline - Date.now();
      if (left <= 0) {
        fired = true;
        setSecondsLeft(null);
        onIdle();
      } else if (warnMs > 0 && left <= warnMs) {
        setSecondsLeft(Math.ceil(left / 1000));
      }
    };
    const reset = () => {
      // 시간이 이미 다 됐다면 연장하지 않고 끝낸다.
      // 태블릿이 꺼져(절전) 있는 동안에는 위의 타이머가 멈추므로, 다시 켜서 화면을 건드린 순간이
      // 타이머보다 먼저 올 수 있다. 그 한 번의 터치로 관리자 화면이 다시 3분 동안 열려 있으면 안 된다.
      if (Date.now() >= deadline) {
        tick();
        return;
      }
      deadline = Date.now() + ms;
      setSecondsLeft(null);
    };
    // 화면이 다시 보이는 순간(절전에서 깨어남, 다른 앱에서 돌아옴)에도 바로 확인한다.
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };

    const timer = window.setInterval(tick, 250);
    const options = { capture: true, passive: true };
    for (const name of ACTIVITY_EVENTS) {
      window.addEventListener(name, reset, options);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      for (const name of ACTIVITY_EVENTS) {
        window.removeEventListener(name, reset, options);
      }
      document.removeEventListener("visibilitychange", onVisible);
      setSecondsLeft(null);
    };
  }, [active, ms, warnMs, onIdle]);

  return active ? secondsLeft : null;
}

/** 키오스크로 세워 두는 동안 화면이 꺼지지 않게 한다. (지원하는 브라우저에서만) */
export function useWakeLock(): void {
  useEffect(() => {
    if (!("wakeLock" in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = async () => {
      if (disposed || document.visibilityState !== "visible") return;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (disposed) {
          void lock.release().catch(() => {});
        } else {
          sentinel = lock;
        }
      } catch {
        // 절전 모드 등에서는 거부될 수 있다. 방문록 동작에는 영향이 없다.
      }
    };

    void acquire();
    // 화면이 꺼졌다 켜지면 잠금이 풀리므로 다시 요청한다.
    document.addEventListener("visibilitychange", acquire);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", acquire);
      void sentinel?.release().catch(() => {});
    };
  }, []);
}

/** 현재 시각(epoch ms). intervalMs 마다 화면을 다시 그린다. (시계·머문 시간 표시용) */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function columnsFor(minWidth: number, max: number): number {
  return Math.max(1, Math.min(max, Math.floor(window.innerWidth / minWidth)));
}

/** 화면 너비에 들어가는 열 수. (minWidth: 한 열에 필요한 최소 너비) */
export function useColumnCount(minWidth: number, max = 5): number {
  const [count, setCount] = useState(() => columnsFor(minWidth, max));
  useEffect(() => {
    const update = () => setCount(columnsFor(minWidth, max));
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [minWidth, max]);
  return count;
}

/**
 * 길게 누르기. 손가락을 떼거나 조금이라도 끌면 취소된다.
 * 키보드에서는 Enter 로 바로 실행된다.
 */
export function useLongPress(onLongPress: () => void, ms = 1200) {
  const [pressing, setPressing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const origin = useRef<{ x: number; y: number } | null>(null);

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    origin.current = null;
    setPressing(false);
  }, []);

  useEffect(() => cancel, [cancel]);

  return {
    pressing,
    handlers: {
      onPointerDown(event: PointerEvent) {
        if (event.pointerType === "mouse" && event.button !== 0) return;
        cancel();
        origin.current = { x: event.clientX, y: event.clientY };
        setPressing(true);
        timer.current = window.setTimeout(() => {
          cancel();
          onLongPress();
        }, ms);
      },
      onPointerMove(event: PointerEvent) {
        const start = origin.current;
        if (!start) return;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 16) {
          cancel();
        }
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onKeyDown(event: KeyboardEvent) {
        if (event.key === "Enter" && !event.repeat) onLongPress();
      },
    },
  };
}

/**
 * 새 버전이 배포되면 서비스 워커가 바뀐다. 방문자가 작성 중일 때는 건드리지 않고,
 * canReload(첫 화면에서 쉬는 중)일 때 새로고침해 새 버전을 적용한다.
 */
export function useAppUpdate(canReload: boolean): void {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    // 처음 설치되어 페이지를 맡는 것은 업데이트가 아니다. 그다음 변경부터 센다.
    let controlled = navigator.serviceWorker.controller !== null;
    const onChange = () => {
      if (controlled) setReady(true);
      controlled = true;
    };
    navigator.serviceWorker.addEventListener("controllerchange", onChange);
    return () =>
      navigator.serviceWorker.removeEventListener("controllerchange", onChange);
  }, []);

  useEffect(() => {
    if (ready && canReload) window.location.reload();
  }, [ready, canReload]);
}

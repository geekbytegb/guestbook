// 새 버전 확인.
// 태블릿은 앱을 열 때와 한 시간마다 스스로 새 버전을 확인한다. (main.tsx)
// 행사 당일에 고친 것을 바로 받게 하고 싶을 때는 관리자 화면의 "업데이트 확인"으로 지금 확인한다.

/**
 * updated: 새 버전을 받았다. 첫 화면으로 나가면 적용된다. (hooks.ts 의 useAppUpdate)
 * latest: 이미 최신 버전이다.
 * unavailable: 오프라인 캐시(서비스 워커)가 없는 환경이라 확인할 수 없다. (http 주소, 개발 서버 등)
 */
export type UpdateCheck = "updated" | "latest" | "unavailable";

/** 이 파일이 쓰는 만큼의 서비스 워커 등록 정보. (테스트에서 가짜로 바꿔 끼운다.) */
interface WorkerRegistration {
  update(): Promise<unknown>;
  readonly installing: unknown;
  readonly waiting: unknown;
  readonly active: unknown;
}

interface WorkerContainer {
  getRegistration(): Promise<WorkerRegistration | undefined>;
}

function browserContainer(): WorkerContainer | undefined {
  // 서비스 워커는 https(또는 localhost)에서만 제공된다.
  return typeof navigator !== "undefined" && "serviceWorker" in navigator
    ? navigator.serviceWorker
    : undefined;
}

/**
 * 서버에 새 버전이 있는지 지금 확인한다.
 * 인터넷에 연결되어 있지 않으면 오류를 던진다.
 */
export async function checkForUpdate(
  container: WorkerContainer | undefined = browserContainer(),
): Promise<UpdateCheck> {
  const registration = await container?.getRegistration();
  if (!registration) return "unavailable";
  const before = registration.active;
  await registration.update();
  // 새 버전이 있으면 내려받는 중(installing)이거나, 벌써 받아서 바뀌어 있다.
  const changed =
    registration.installing !== null ||
    registration.waiting !== null ||
    registration.active !== before;
  return changed ? "updated" : "latest";
}

// 태블릿 연결에 쓰는 서버(Firebase) 설정.
// 값은 저장소에 적지 않고 빌드할 때 환경 변수로 넣는다. (.env.example 참고)
// 값이 없으면 연결 기능 없이, 태블릿 한 대에서만 동작하는 방문록이 된다.

const env = import.meta.env;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY ?? "",
  projectId: env.VITE_FIREBASE_PROJECT_ID ?? "",
  appId: env.VITE_FIREBASE_APP_ID ?? "",
};

/** 이 빌드에 서버 설정이 들어 있는지. */
export const syncAvailable = Object.values(firebaseConfig).every(Boolean);

/** 개발·검증용: 실제 서버 대신 이 주소의 에뮬레이터에 연결한다. (예: localhost:8080) */
export const emulatorHost: string = env.VITE_FIREBASE_EMULATOR_HOST ?? "";

/// <reference types="vite/client" />

/** 빌드할 때 vite.config.ts 가 넣는 값. 예: "2026-12-14 21:07 · f2782f5" (커밋한 시각 · 커밋) */
declare const __APP_VERSION__: string;

interface Window {
  /** public/compat.js 가 정의한다. 앱 코드가 실행되기 시작했음을 알린다. */
  __guestbookLoaded?: () => void;
  /** public/compat.js 가 정의한다. 앱이 화면을 그렸음을 알려, "열 수 없습니다" 안내가 뜨지 않게 한다. */
  __guestbookStarted?: () => void;
}

interface ImportMetaEnv {
  /** 태블릿 연결용 Firebase 설정. 없으면 연결 기능 없이 동작한다. (.env.example 참고) */
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
  /** 개발·검증용 Firestore 에뮬레이터 주소. (예: localhost:8080) */
  readonly VITE_FIREBASE_EMULATOR_HOST?: string;
}

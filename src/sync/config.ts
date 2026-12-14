// 태블릿 연결에 쓰는 시트(Apps Script 웹 앱)의 주소.
// 저장소에는 적지 않고 빌드할 때 환경 변수로 넣는다. (.env.example 참고)
// 값이 없으면 연결 기능 없이, 태블릿 한 대에서만 동작하는 방문록이 된다.
//
// 이 주소는 비밀이 아니다. 배포된 앱 파일에 들어 있어 누구나 볼 수 있고,
// 기록을 지키는 것은 주소가 아니라 요청마다 확인하는 연결 키다.

const raw = (import.meta.env.VITE_SHEET_ENDPOINT ?? "").trim();

/** Apps Script 웹 앱 주소, 또는 개발용 로컬 서버(npm run dev:sheet). vite.config.ts 도 같은 모양만 받는다. */
const ENDPOINT =
  /^(https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec|http:\/\/(localhost|127\.0\.0\.1):\d+\/[\w/-]*)$/;

export const sheetEndpoint: string = ENDPOINT.test(raw) ? raw : "";

/** 이 빌드에 시트 주소가 들어 있는지. */
export const syncAvailable = sheetEndpoint !== "";

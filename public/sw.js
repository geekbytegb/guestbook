// 방문록 오프라인 캐시용 서비스 워커.
// 아래 두 줄은 빌드할 때 vite.config.ts 가 실제 값으로 바꿔 넣는다. (형식을 바꾸지 말 것)
const VERSION = "dev";
const ASSETS = [];

const PREFIX = "gb-guestbook-";
const CACHE = `${PREFIX}${VERSION}`;

// 서버가 Vary 헤더(예: Vary: Origin)를 보내면 <script crossorigin> 요청이
// 캐시된 파일과 "다른 요청"으로 취급되어 오프라인에서 앱이 열리지 않는다.
// 미리 캐시한 파일은 요청 헤더와 무관한 정적 파일이므로 Vary 를 무시한다.
const MATCH = { ignoreVary: true };

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // 브라우저의 HTTP 캐시에 남은 예전 파일이 섞이지 않도록 항상 서버에서 새로 받는다.
      // (예전 index.html 이 들어가면 오프라인에서 없는 파일을 찾다가 빈 화면이 된다.)
      .then((cache) =>
        cache.addAll(
          ASSETS.map((url) => new Request(url, { cache: "reload" })),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(PREFIX) && key !== CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if (new URL(request.url).origin !== self.location.origin) return;

  // 앱 화면과 그 화면이 쓰는 파일을 항상 같은 묶음(같은 버전의 캐시)에서 꺼낸다.
  // 새 버전은 이 파일(sw.js)이 바뀌면서 통째로 교체되고, 앱이 첫 화면에서 새로고침해 적용한다.
  // 네트워크를 기다리지 않으므로 행사장 와이파이가 느리거나 끊겨도 바로 열린다.
  event.respondWith(respond(request));
});

async function respond(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(
    request.mode === "navigate" ? "./index.html" : request,
    MATCH,
  );
  return cached ?? fetch(request);
}

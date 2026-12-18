// 다른 어떤 코드보다 먼저 실행되어야 한다.
import "./polyfills.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./Workshop.tsx";
import { ReasonForm } from "./Reason.tsx";
import "./styles/base.css";
import "./styles/components.css";
import "./styles/workshop.css";
import "./styles/kiosk.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {location.hash.startsWith("#reason=") ? (
      <ReasonForm code={location.hash.slice(8)} />
    ) : (
      <App />
    )}
  </StrictMode>,
);

/** 태블릿을 며칠씩 켜 둬도 새 버전을 받도록 주기적으로 확인한다. */
const UPDATE_CHECK_MS = 60 * 60 * 1000;

// 한 번 열어 둔 뒤에는 행사장 와이파이가 끊겨도 동작하도록 앱 파일을 캐시한다.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").then(
      (registration) => {
        window.setInterval(() => {
          // 오프라인이면 실패하지만 다음 주기에 다시 시도하므로 무시한다.
          if (navigator.onLine) void registration.update().catch(() => {});
        }, UPDATE_CHECK_MS);
      },
      (error: unknown) => {
        console.warn("오프라인 캐시를 등록하지 못했습니다.", error);
      },
    );
  });
}

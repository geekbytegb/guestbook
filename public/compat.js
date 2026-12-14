// 방문록이 열리지 못하는 브라우저에서 빈 화면 대신 안내를 보여 준다.
// 이 파일은 아주 오래된 브라우저에서도 실행되어야 하므로 옛 문법(ES5)만 쓴다. (빌드 과정에서 바뀌지 않는다.)
// 지원 범위를 바꾸면 vite.config.ts 의 SUPPORTED_BROWSERS 와 README 도 함께 고친다.
(function () {
  "use strict";

  /** 앱 코드가 실행되기 시작했다. (브라우저가 앱 파일을 받아서 읽는 데 성공했다.) */
  var loaded = false;
  /** 앱이 첫 화면을 그렸다. */
  var started = false;
  var notice = null;
  /** 앱 코드가 실행된 뒤 화면이 그려지기를 기다려 주는 시간. 느린 태블릿에서도 넉넉하다. */
  var WAIT_MS = 5000;

  // src/polyfills.ts 가 앱 코드의 맨 처음에 부른다.
  window.__guestbookLoaded = function () {
    loaded = true;
  };

  /** 이 브라우저에 없는 필수 기능의 이름. 다 있으면 null. */
  function missingFeature() {
    if (!("noModule" in document.createElement("script"))) return "module";
    if (typeof Promise !== "function") return "promise";
    if (!window.indexedDB) return "indexeddb";
    if (!window.crypto || !window.crypto.getRandomValues) return "crypto";
    if (!window.PointerEvent) return "pointer";
    if (
      !window.CSS ||
      !window.CSS.supports ||
      !window.CSS.supports("width", "clamp(1px, 2px, 3px)")
    ) {
      return "css";
    }
    return null;
  }

  function add(parent, tag, text, style) {
    var element = document.createElement(tag);
    element.appendChild(document.createTextNode(text));
    element.style.cssText = style;
    parent.appendChild(element);
    return element;
  }

  function show(reason) {
    if (started || notice) return;
    var root = document.getElementById("root");
    if (root) root.style.display = "none";

    notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.style.cssText =
      "position:fixed;top:0;right:0;bottom:0;left:0;z-index:99;overflow:auto;" +
      "padding:12vh 8vw;background:#0c0d15;color:#f6f7fb;text-align:center;word-break:keep-all;" +
      "font:18px/1.6 'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',sans-serif;";
    add(
      notice,
      "h1",
      "이 브라우저에서는 방문록을 열 수 없습니다",
      "margin:0 0 16px;font-size:26px;line-height:1.3;"
    );
    add(
      notice,
      "p",
      "브라우저(Chrome 또는 Safari)와 태블릿 소프트웨어를 최신 버전으로 업데이트한 뒤 다시 열어 주세요.",
      "margin:0 auto 10px;max-width:34em;color:#a9afc0;"
    );
    add(
      notice,
      "p",
      "iPad는 iPadOS 14.5 이상, 안드로이드 태블릿은 Chrome 85 이상(또는 삼성 인터넷 14 이상)이 필요합니다. 사생활 보호(시크릿) 모드에서는 열리지 않습니다.",
      "margin:0 auto 28px;max-width:34em;color:#a9afc0;"
    );
    var button = add(
      notice,
      "button",
      "다시 시도",
      "min-height:56px;padding:0 32px;border:0;border-radius:14px;background:#f6f7fb;" +
        "color:#12141d;font:inherit;font-weight:700;"
    );
    button.type = "button";
    button.onclick = function () {
      window.location.reload();
    };
    add(
      notice,
      "p",
      "(원인: " + reason + ")",
      "margin:24px 0 0;color:#7a8094;font-size:13px;"
    );
    document.body.appendChild(notice);
  }

  // 앱(src/App.tsx)이 첫 화면을 그리면 부른다.
  window.__guestbookStarted = function () {
    started = true;
    if (!notice) return;
    // 안내를 띄운 뒤에 앱이 열렸다면(느린 태블릿) 안내를 거둔다.
    if (notice.parentNode) notice.parentNode.removeChild(notice);
    notice = null;
    var root = document.getElementById("root");
    if (root) root.style.display = "";
  };

  var missing = missingFeature();
  if (missing) {
    show(missing);
    return;
  }

  // 앱 코드를 읽지 못하는 브라우저(문법을 모르는 오래된 버전)는 여기서 오류가 난다.
  window.addEventListener("error", function (event) {
    if (!started && event && event.message) show("script");
  });

  // 페이지를 다 읽었는데 앱 코드가 한 줄도 실행되지 않았다면, 파일을 받지 못했거나 문법을 읽지 못한 것이다.
  // (Safari 는 이때 오류를 알려 주지 않는다.) 실행은 됐는데 화면이 그려지지 않는 경우는 조금 기다려 본다.
  window.addEventListener("load", function () {
    if (!loaded) {
      show("load");
      return;
    }
    window.setTimeout(function () {
      show("timeout");
    }, WAIT_MS);
  });
})();

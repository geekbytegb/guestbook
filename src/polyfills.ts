// 오래된 태블릿에 없는 기능 가운데, 앱이 쓰는 라이브러리가 필요로 하는 것만 채운다.
// (앱 코드 자체는 지원 범위의 브라우저에 있는 기능만 쓴다. tsconfig 의 lib 가 ES2020 이라 더 새 기능은 타입 검사에서 걸린다.)

// 앱 코드가 실행되기 시작했음을 알린다. (public/compat.js: 이 신호가 없으면 "열 수 없습니다" 안내를 바로 띄운다.)
window.__guestbookLoaded?.();

// Object.hasOwn: Safari 15.3 이하 · Chrome 92 이하에 없다. Firebase 안의 코드가 쓴다.
const target = Object as {
  hasOwn?: (value: object, key: PropertyKey) => boolean;
};
if (typeof target.hasOwn !== "function") {
  Object.defineProperty(Object, "hasOwn", {
    value: (value: object, key: PropertyKey) =>
      Object.prototype.hasOwnProperty.call(Object(value), key),
    configurable: true,
    writable: true,
  });
}

export {};

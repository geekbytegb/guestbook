function isIosHomeScreenApp(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * 내용을 파일로 내보낸다.
 * 사용자가 공유 시트를 닫아 취소했으면 false 를 돌려준다.
 * (다운로드 방식은 브라우저가 저장 결과를 알려 주지 않으므로 시작만 확인된다.)
 */
export async function saveFile(
  filename: string,
  mime: string,
  content: string,
): Promise<boolean> {
  const blob = new Blob([content], { type: mime });

  // 홈 화면에 추가한 iPad 앱에서는 다운로드 링크가 불안정하므로 공유 시트("파일에 저장")를 쓴다.
  if (isIosHomeScreenApp() && typeof navigator.canShare === "function") {
    const file = new File([blob], filename, { type: mime });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: filename });
        return true;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return false; // 사용자가 공유 시트를 닫음
        }
        // 그 밖의 실패는 아래 다운로드 방식으로 다시 시도한다.
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return true;
}

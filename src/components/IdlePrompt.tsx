interface Props {
  secondsLeft: number;
  title: string;
  message: string;
}

/**
 * 한동안 조작이 없을 때 처음 화면으로 돌아가기 전에 띄우는 안내.
 * 화면 어디든 누르면 닫히고 시간이 다시 처음부터 계산된다.
 */
export default function IdlePrompt({ secondsLeft, title, message }: Props) {
  return (
    <div className="dialog-backdrop idle-backdrop" role="status">
      <div className="dialog idle-dialog">
        <p className="idle-seconds" aria-hidden="true">
          {secondsLeft}
        </p>
        <h2>{title}</h2>
        <p>{message}</p>
        <button type="button" className="btn btn-light btn-lg">
          계속하기
        </button>
      </div>
    </div>
  );
}

import type { Toast } from '../useLiquidx';

export function Toasts({ toasts }: { toasts: Toast[] }) {
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span>{t.text}</span>
          {t.href && (
            <a href={t.href} target="_blank" rel="noreferrer">
              View ↗
            </a>
          )}
        </div>
      ))}
    </div>
  );
}

import { isWishCount, WISH_COUNT_LIMIT, type WishDefinition } from '@nan-studio/protocol';
import './wish-budget.css';

const presets = [
  { name: '轻量', maxRounds: 10, maxMinutes: 30 },
  { name: '标准', maxRounds: 20, maxMinutes: 60 },
  { name: '深度', maxRounds: 50, maxMinutes: 180 },
];
const fields = [
  ['maxRounds', '最大轮数', '轮', 1],
  ['maxMinutes', '最长运行时间', '分钟', 5],
  ['watchdogMinutes', '超时提醒', '分钟', 1],
] as const;

export function WishBudget({
  value,
  locked,
  onChange,
}: {
  value: WishDefinition;
  locked: boolean;
  onChange: (patch: Partial<WishDefinition>) => void;
}) {
  return (
    <section className="wish-budget" aria-label="执行预算">
      <div className="wish-line">
        <strong>
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="12" cy="13" r="8.5" />
            <path d="M10 2h4m-2 6v5l3 2M20 5l-2 2" />
          </svg>
          执行预算
        </strong>
        {!locked && (
          <div className="wish-presets">
            {presets.map(({ name, maxRounds, maxMinutes }) => (
              <button
                type="button"
                key={name}
                title={`${maxRounds} 轮 · ${maxMinutes} 分钟`}
                aria-pressed={maxRounds === value.maxRounds && maxMinutes === value.maxMinutes}
                onClick={() => onChange({ maxRounds, maxMinutes })}
              >
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="wish-budget-fields">
        {fields.map(([key, title, unit, step]) => {
          const n = value[key];
          const update = (next: number) => onChange({ [key]: next });
          return (
            <div
              key={key}
              className={key === 'watchdogMinutes' ? 'wish-budget-field is-reminder' : 'wish-budget-field'}
            >
              <span>{title}</span>
              <div className="wish-stepper">
                {!locked && (
                  <button
                    type="button"
                    aria-label={`减少${title}`}
                    disabled={n <= 1}
                    onClick={() => update(Math.max(1, n - step))}
                  >
                    −
                  </button>
                )}
                <div>
                  {locked ? (
                    <strong>{n}</strong>
                  ) : (
                    <input
                      type="number"
                      inputMode="numeric"
                      aria-label={title}
                      min={1}
                      max={WISH_COUNT_LIMIT}
                      step={1}
                      aria-invalid={!isWishCount(n)}
                      value={n || ''}
                      style={{ width: `${Math.max(2, String(n).length)}.2ch` }}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => update(Number(e.target.value))}
                    />
                  )}
                  <span>{unit}</span>
                </div>
                {!locked && (
                  <button
                    type="button"
                    aria-label={`增加${title}`}
                    disabled={n >= WISH_COUNT_LIMIT}
                    onClick={() => update(Math.min(WISH_COUNT_LIMIT, n + step))}
                  >
                    ＋
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <small>成员超过提醒间隔仍未回报时，提醒队长检查。</small>
      {!locked && fields.some(([key]) => !isWishCount(value[key])) && (
        <small role="alert">预算和提醒间隔请填写 1 至 1,000,000 的整数。</small>
      )}
    </section>
  );
}

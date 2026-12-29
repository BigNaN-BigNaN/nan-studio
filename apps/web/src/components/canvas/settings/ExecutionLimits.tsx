type Limits = { maxConcurrentWorks?: number; maxRelayRounds?: number };
export function ExecutionLimits({ value, onChange }: { value: Limits; onChange: (patch: Limits) => void }) {
  return (
    <>
      {(
        [
          ['maxConcurrentWorks', '最大并发工作数', 10],
          ['maxRelayRounds', '最大接力次数', 20],
        ] as const
      ).map(([key, label, fallback]) => (
        <label key={key} className="row" style={{ gap: 6 }}>
          {label}
          <input
            key={value[key] ?? fallback}
            type="number"
            min={1}
            style={{ width: 80 }}
            defaultValue={value[key] ?? fallback}
            onBlur={(e) => {
              const n = e.currentTarget.valueAsNumber;
              if (Number.isSafeInteger(n) && n > 0) {
                if (n !== (value[key] ?? fallback)) onChange({ [key]: n });
              } else e.currentTarget.value = String(value[key] ?? fallback);
            }}
          />
        </label>
      ))}
    </>
  );
}

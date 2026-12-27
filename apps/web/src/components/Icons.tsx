export function NaNBrandMark({ size = 'sm' }: { readonly size?: 'sm' | 'lg' }) {
  return (
    <div className={`brand-mark ${size}`} data-testid="brand-mark">
      <span className="brand-word">NaN</span>
      <span className="brand-sep" aria-hidden="true" />
      <span className="brand-sub">Studio</span>
    </div>
  );
}

export function BrandSignature() {
  return (
    <div className="brand-signature">
      <span>
        让每一次思考<b>持续接力。</b>
      </span>
      <span lang="en">N Agents. N Possibilities.</span>
    </div>
  );
}

export function IconLock() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.35" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

export function IconChevronDown() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

export function IconChevronRight() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 4l4 4-4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

export function IconDocument() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.5 2h6l3 3v9h-9V2Z" stroke="currentColor" strokeWidth="1.3" />
      <path d="M9.5 2v3h3" stroke="currentColor" strokeWidth="1.3" />
      <path d="M5.5 8.5h5M5.5 11h3.5" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

export function IconCheck() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M3.2 8.4l3.1 3.1L12.8 4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" />
    </svg>
  );
}

export function IconAlertTriangle() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 2.2L14.2 13.5H1.8L8 2.2Z" stroke="currentColor" strokeWidth="1.35" />
      <path d="M8 6.4v3.4M8 11.4v.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
    </svg>
  );
}

export function IconMoreDots() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.2" fill="currentColor" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.2" fill="currentColor" />
    </svg>
  );
}

export function IconRefresh() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M13.2 6.2A5.5 5.5 0 0 0 3.4 4.6M2.8 9.8A5.5 5.5 0 0 0 12.6 11.4"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      <path d="M13.5 2.8V6.4H9.9M2.5 13.2V9.6H6.1" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

export function IconGitBranch() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="4.5" cy="12.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <circle cx="11.5" cy="5.5" r="1.5" stroke="currentColor" strokeWidth="1.35" />
      <path d="M4.5 5V11M4.5 9C4.5 7 11.5 8.5 11.5 7" stroke="currentColor" strokeWidth="1.35" />
    </svg>
  );
}

const shapes = {
  home: 'M3 10L12 3L21 10V21H15V14H9V21H3Z',
  work: 'M3 4H10V11H3ZM14 14H21V21H14ZM10 7H17V14M6 11V18H14',
  agents: 'M5 7H19Q21 7 21 10V18H3V10Q3 7 5 7M12 7V3M9 3H15M8 12V13M16 12V13M1 12V15M23 12V15',
  assets: 'M3 7L12 2L21 7V17L12 22L3 17ZM3 7L12 12L21 7M12 12V22',
  workspaces: 'M2 6Q2 4 4 4H9L12 7H20Q22 7 22 9V18Q22 20 20 20H4Q2 20 2 18ZM2 10H22',
  engines: 'M3 5H21V19H3ZM7 9L10 12L7 15M13 15H17',
  listFilter: 'M3 6H21M6 12H18M10 18H14',
  settings: 'M3 7H8M12 7H21M3 17H13M17 17H21M8 4H12V10H8ZM13 14H17V20H13Z',
  search: 'M17 10A7 7 0 1 1 3 10A7 7 0 1 1 17 10M15 15L21 21',
  panel: 'M3 4H21V20H3ZM9 4V20',
  stats: 'M3 3V21H21M8 16V11M13 16V5M18 16V9',
  chat: 'M3 4H21V17H10L5 21V17H3ZM7 9H17M7 13H13',
  appearance: 'M20 15A9 9 0 0 1 9 3A9 9 0 1 0 20 15Z',
  sun: 'M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12M12 2V4M12 20V22M2 12H4M20 12H22M5 5L6.4 6.4M17.6 17.6L19 19M5 19L6.4 17.6M17.6 6.4L19 5',
  monitor: 'M4 4H20Q22 4 22 6V15Q22 17 20 17H4Q2 17 2 15V6Q2 4 4 4ZM12 17V21M8 21H16',
  federation: 'M3 12H21M12 3V21M21 12A9 9 0 1 1 3 12A9 9 0 1 1 21 12',
};
export function StudioIcon({ name }: { readonly name: keyof typeof shapes }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={shapes[name]} />
    </svg>
  );
}

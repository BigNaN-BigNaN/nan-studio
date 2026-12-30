const shapes: [RegExp, string][] = [
  [/删除|移除|断开|拆除/, 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7'],
  [/许愿/, 'M10 3Q10 12 2 13Q10 13 10 22Q11 13 19 13Q11 12 10 3ZM19 2v6m-3-3h6'],
  [/对话|会话|回复/, 'M5 4h14q2 0 2 2v10q0 2-2 2H9l-6 4V6q0-2 2-2ZM7 9h10M7 13h6'],
  [/模板/, 'M3 4h18v16H3ZM3 10h18M10 10v10'],
  [/撤销|重试/, 'M9 5 3 11l6 6M3 11h11q7 0 7 8'],
  [/重做/, 'M15 5l6 6-6 6M21 11H10q-7 0-7 8'],
  [/布局/, 'M3 3h7v7H3ZM14 3h7v7h-7ZM3 14h7v7H3ZM14 14h7v7h-7Z'],
  [/适应/, 'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6'],
  [/指令/, 'M3 4h18v16H3ZM7 9l3 3-3 3m6 0h4'],
  [/释放/, 'M6 10V7a6 6 0 0 1 12 0M4 10h16v11H4ZM12 14v3'],
  [/锁/, 'M7 10V7a5 5 0 0 1 10 0v3M4 10h16v11H4ZM12 14v3'],
  [/合回|合入/, 'M6 3v14m12-9q0 6-12 6M15 5a3 3 0 1 0 6 0a3 3 0 1 0-6 0M3 20h6'],
  [/分支|下游/, 'M6 3v18M6 15Q18 15 18 5M14 8l4-4 4 4'],
  [/判断|条件/, 'M12 2 22 12 12 22 2 12Z'],
  [/接力|下一棒/, 'm4 5 7 7-7 7m9-14 7 7-7 7'],
  [/图片/, 'M3 3h18v18H3ZM3 17l6-6 5 5 3-3 4 4M16 7h1v1h-1Z'],
  [/文本/, 'M4 8V4h16v4M12 4v16m-4 0h8'],
  [/注释|分组|折叠/, 'M3 3h13v13H3Zm6 13v5h12V9h-5'],
  [/素材|文件|交付/, 'M2 6h8l2 2h10v13H2ZM5 3h7l2 2h5'],
  [/历史|等待/, 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 6v6l4 2'],
  [/命名|编辑|配置/, 'M4 16 17 3l4 4L8 20l-5 1ZM14 6l4 4'],
  [/确认|批准|验收/, 'M4 12l5 5L20 6'],
  [/查看|详情/, 'M2 12Q12-3 22 12Q12 27 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0'],
  [/引用/, 'M10 8l4-4a4 4 0 0 1 6 6l-4 4M14 16l-4 4a4 4 0 0 1-6-6l4-4M8 16l8-8'],
  [/颜色/, 'M12 2Q4 11 4 14a8 8 0 0 0 16 0Q20 11 12 2Z'],
  [/执行|规划/, 'M6 3v18l15-9Z'],
];
export function MenuIcon({ label, id }: { label: string; id: string }) {
  const d = id.startsWith('insert-template-')
    ? 'M5 2h10l4 4v16H5ZM9 11h6M9 15h4'
    : (shapes.find(([test]) => test.test(label))?.[1] ?? 'M3 3h7v6H3ZM14 15h7v6h-7ZM6 9v9h8');
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}

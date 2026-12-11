// Inline SVG icons from the design prototypes (stroke icons, currentColor).

type P = { size?: number };
const svg = (size: number, children: React.ReactNode, strokeWidth = 2.2) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={strokeWidth}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);

export const ShieldCheck = ({ size = 20 }: P) =>
  svg(size, <><path d="M12 2L4 5.5v6.2c0 5.1 3.4 9.7 8 10.8 4.6-1.1 8-5.7 8-10.8V5.5L12 2z" /><path d="M9 12l2 2 4-4" /></>);
export const Shield = ({ size = 16 }: P) => svg(size, <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />);
export const WalletIcon = ({ size = 18 }: P) => svg(size, <><rect x="2" y="5" width="20" height="14" rx="3" /><path d="M16 12h.01" /></>);
export const Check = ({ size = 16 }: P) => svg(size, <path d="M20 6L9 17l-5-5" />);
export const Doc = ({ size = 16 }: P) =>
  svg(size, <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /><path d="M8 13h8" /><path d="M8 17h5" /></>, 2);
export const PauseBars = ({ size = 16 }: P) => svg(size, <><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></>);
export const PauseCircle = ({ size = 20 }: P) =>
  svg(size, <><circle cx="12" cy="12" r="10" /><line x1="10" y1="15" x2="10" y2="9" /><line x1="14" y1="15" x2="14" y2="9" /></>);
export const Layers = ({ size = 13 }: P) => svg(size, <><polygon points="12 2 2 7 12 12 22 7 12 2" /><polyline points="2 17 12 22 22 17" /></>);
export const Copy = ({ size = 14 }: P) =>
  svg(size, <><rect x="9" y="9" width="13" height="13" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>, 2);
export const ArrowDown = ({ size = 16 }: P) => svg(size, <><path d="M12 5v14" /><path d="M5 12l7 7 7-7" /></>, 2.3);
export const ArrowUp = ({ size = 16 }: P) => svg(size, <><path d="M12 19V5" /><path d="M5 12l7-7 7 7" /></>, 2.3);
export const ArrowRight = ({ size = 16 }: P) => svg(size, <><path d="M5 12h14" /><path d="M13 5l7 7-7 7" /></>, 2.4);
export const Info = ({ size = 16 }: P) =>
  svg(size, <><circle cx="12" cy="12" r="10" /><line x1="12" y1="16" x2="12" y2="12" /><line x1="12" y1="8" x2="12.01" y2="8" /></>);
export const Close = ({ size = 18 }: P) => svg(size, <><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></>);
export const Grid = ({ size = 20 }: P) =>
  svg(size, <><rect x="3" y="3" width="7" height="9" rx="2" /><rect x="14" y="3" width="7" height="5" rx="2" /><rect x="14" y="12" width="7" height="9" rx="2" /><rect x="3" y="16" width="7" height="5" rx="2" /></>, 2);
export const Pulse = ({ size = 20 }: P) => svg(size, <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />, 2);
export const Refresh = ({ size = 16 }: P) =>
  svg(size, <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></>);
export const Alert = ({ size = 18 }: P) =>
  svg(size, <><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" /><line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" /></>);
export const Ban = ({ size = 13 }: P) => svg(size, <><circle cx="12" cy="12" r="10" /><line x1="4.93" y1="4.93" x2="19.07" y2="19.07" /></>);
export const Search = ({ size = 16 }: P) => svg(size, <><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.35-4.35" /></>);
export const Plus = ({ size = 16 }: P) => svg(size, <><path d="M12 5v14" /><path d="M5 12h14" /></>, 2.3);
export const Help = ({ size = 16 }: P) =>
  svg(size, <><circle cx="12" cy="12" r="10" /><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" /><path d="M12 17h.01" /></>);

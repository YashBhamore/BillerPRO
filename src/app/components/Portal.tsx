import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';

// Bottom sheets and dialogs render at the end of <body>, above the tab bar.
// Inside the app's scroll area they could be painted under the bar: iOS
// home-screen apps put that area in its own layer, which buried the sheet's
// lower buttons (seen: "Download Excel file" hidden behind the bar).
export function Portal({ children }: { children: ReactNode }) {
  return typeof document === 'undefined' ? <>{children}</> : createPortal(children, document.body);
}

import { createContext, useContext } from "react";

/**
 * Perps, Markets and Portfolio stay mounted once visited (routes/dock-layout.tsx),
 * so switching tabs never reloads their data. This is false while a page sits
 * hidden behind another tab, for the few things that must not show from there
 * (popups that open on their own, the phone order ticket).
 */
export const TabActiveContext = createContext(true);

export function useTabActive(): boolean {
  return useContext(TabActiveContext);
}

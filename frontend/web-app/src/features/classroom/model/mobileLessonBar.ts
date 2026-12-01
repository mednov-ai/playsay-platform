import { createContext } from "react";

/**
 * Slots of the compact phone lesson bar. Components that own the lesson controls render
 * into these hosts in phone classroom modes instead of drawing their own rows above the
 * material. A null host keeps the component's regular placement.
 */
export type MobileLessonBarHosts = {
  menuHost: HTMLElement | null;
  pagesHost: HTMLElement | null;
  toolHost: HTMLElement | null;
};

export const MobileLessonBarHostsContext = createContext<MobileLessonBarHosts | null>(null);

import { createContext } from "react";

/** The camera column slot that holds the full page list on a desktop lesson. */
export const LessonPagePickerHost = createContext<HTMLElement | null>(null);

/**
 * The slot in the single lesson row that holds the compact "2 / 3" page select when there is
 * no camera column, for example on a tablet.
 */
export const LessonPageSelectHost = createContext<HTMLElement | null>(null);

/** True inside a live lesson, where the lesson row names the material and its pages. */
export const LessonChrome = createContext(false);

import { createContext } from "react";

/** The slot in the open lesson panel that holds the teacher's full page list. */
export const LessonPagePickerHost = createContext<HTMLElement | null>(null);

/**
 * The slot in the single lesson row that holds the compact "2 / 3" page select on a desktop or
 * tablet lesson.
 */
export const LessonPageSelectHost = createContext<HTMLElement | null>(null);

/** True inside a live lesson, where the lesson row names the material and its pages. */
export const LessonChrome = createContext(false);

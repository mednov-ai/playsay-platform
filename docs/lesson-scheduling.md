# Lesson scheduling

Authorized teachers can directly create a planned lesson for the current minute or any future start, including one to ten minutes ahead. Creation has no minimum positive lead time and does not require creating a later lesson and rescheduling it. The current minute's elapsed seconds do not invalidate the selected start.

Date/time inputs retain the existing browser scheduling timezone. The corresponding UTC instant is sent unchanged and the scheduled end is calculated from the same start and chosen duration; no silent shift to a later slot is allowed. Reloaded lesson detail and the authorized student snapshot retain that interval.

The quick-create form accepts whole-minute durations from 10 through 180, including the default/preset of 45 minutes. The decrease/increase buttons change the current duration by ten minutes within those bounds; values such as 35 and 55 remain valid. Native field validation must accept every supported preset and stepper result before allowing submission.

Creation remains separate from teacher start, student admission and classroom credentials. Existing roster/material authorization, recurrence, reminders, planned-lesson visibility and server-authoritative opening/deadline/extension policies apply. Failed creation preserves the teacher's selections and does not show success.

Regression acceptance includes current-minute start with elapsed seconds, +1/+5/+10 minutes, normal future creation, UTC+03:00 conversion and midnight rollover. Verify actual native form submission in desktop/mobile Chromium and WebKit, plus API persistence, recurrence and the authorized student snapshot. Local component/browser fixtures and H2 checks do not establish DEV or production acceptance.

## Collision checks and teacher MCP

Calendar creation, full edits (including roster changes) and rescheduling use the same availability rule as MCP. An occupied interval belongs to a teacher or student in a SCHEDULED or IN_PROGRESS lesson. Two intervals overlap if each starts before the other ends. Entry grace, classroom extensions, completed and cancelled lessons do not block adjacent slots. A conflict returns HTTP 409 with `SCHEDULE_CONFLICT` and no private information about the blocking lesson.

Writers lock the union of original and target participants by ordered user ID before checking the calendar, including when there are no existing lessons. They recheck the selected rows, permissions and final intervals under lock. A move excludes the original selected intervals and validates their replacements against each other and unaffected lessons. Changes, reminder updates and command recording share one transaction. Realtime notifications follow commit. A cancellation leaves the rest of the series intact.

Teacher MCP selects owned scheduled lessons and authorized students. It accepts minute-precision local times and an IANA zone. Missing or ambiguous local times require clarification. A new series follows the school recurrence rules. See [teacher setup, prompts and commands](mcp/README.md#расписание).

# Shared external activities

Honey School can present a public HTTPS activity inside a live shared lesson even when the provider forbids iframe embedding. The teacher's Chrome/Edge tab is the host: the Honey School extension captures that tab, the web app publishes its video/audio to the existing LiveKit room, and participant input is applied to the host tab through the Chrome Debugger protocol.

## Supported providers

The following hosts are classified as `GUARANTEED`:

- `liveworksheets.com`
- `wordwall.net`
- `islcollective.com`
- `topworksheets.com`
- `jeopardylabs.com`

Other public HTTPS hosts are stored as `EXPERIMENTAL`. Localhost, `.local`, private/reserved IP literals, credentialed URLs, non-HTTPS URLs, control characters, and URLs longer than 2048 characters are rejected. The API never fetches the submitted URL: guaranteed-provider classification and persistence depend only on the normalized URL and must remain successful when the provider blocks server-side HTTP clients.

## Install the extension

Chrome or Edge 116+ is required. The source directory is not itself an installable extension: the browser must receive a directory with `manifest.json` at its root.

1. From `frontend/`, run `npm ci` and then `npm --workspace browser-extension run package`.
2. Open `chrome://extensions` or `edge://extensions`, enable developer mode, and choose **Load unpacked**.
3. Select `frontend/browser-extension/dist` — do not select `frontend/browser-extension`.
4. Pin the bee action through the browser's extensions menu.
5. Set `VITE_EXTERNAL_ACTIVITY_ENABLED=true` for production-mode builds. Local development enables the feature automatically, and Jenkins sets the flag for deployable dev builds and fixed-width numeric production releases.

Shared external activities are eligible for production only after the complete dev browser lifecycle matrix passes. Jenkins sets `VITE_EXTERNAL_ACTIVITY_ENABLED=true` for dev deployments and numeric production releases, and the CI contract rejects a release pipeline that omits it. Promotion remains a separate reviewed GitOps action followed by a canary on both supported production origins. A deliberately disabled rollback build shows an explicit unavailable state instead of accepting a launcher click that cannot start an extension session.

The packaged Jenkins artifact is `frontend/browser-extension/playsay-browser-extension.zip`. Extract it completely, then load the extracted directory that contains `manifest.json`; do not select the ZIP itself. The archive includes `INSTALL-RU.md` with the same installation, update, troubleshooting, and lesson-use steps.

To update an unpacked installation, replace/rebuild its files and click **Reload** on the extension card. If Chrome reports `Manifest file is missing or unreadable`, the wrong directory was selected or the build has not produced `dist/manifest.json`.

Version `0.1.11` is the current unpacked/Jenkins artifact; the web application accepts `0.1.8` and later. Version 0.1.8 introduced the behavior below: it keeps the version-1 web lifecycle and temporary Chrome Debugger attachment, gives every input an event id and a stable result, deduplicates repeated delivery, and refreshes viewport geometry after resize, reload, back navigation, and top-level navigation. Trusted pointer, wheel, and keyboard input therefore reaches canvas and nested-frame providers such as Wordwall with an observable outcome. Chrome shows its standard "started debugging this browser" banner on the teacher's browser while sharing; an extension cannot suppress it, and participants do not see it because only the tab content is captured. The teacher page warns the teacher about this banner on the bee-action step and asks them not to press Cancel, which detaches the debugger and disables participant input. Stop/return detaches immediately. Any later shipped extension source, manifest behavior or permissions, runtime bundle, or user-facing asset change must increment the manifest/package patch version again, synchronize the lockfile/tests/install guidance, and confirm the new version on `chrome://extensions`. Chrome Web Store and Edge Add-ons publication are not part of the current release flow.

Version `0.1.9` adds:

- **Input order.** It dispatches a session's input strictly in arrival order. A command that does not settle within about 2 seconds resolves as `DEBUGGER_FAILED` and the queue continues.
- **Per-input cost.** It tracks provider-tab liveness from tab and debugger lifecycle events. It refreshes viewport geometry only on resize, load, top-level navigation or when the geometry is missing. It keeps the input-result history in memory, so steady input performs no tab lookup, viewport query or storage write before its acknowledgement.
- **Readiness probe.** It answers a version-1 `PING` page probe with `EXTENSION_READY`.

Version `0.1.10` accepts an optional `frameAspect` on input commands. Chrome captures a tab into a fixed-size frame and adds black bars when the proportions differ, so the extension removes those bars from pointer and scroll coordinates using the current viewport. The host page sends the field only to 0.1.10 or later. With an older extension, input near the edges can land beside the target when the teacher's tab is not 16:9.

Version `0.1.11` sends the key code for Backspace, Delete, Enter, Tab, Escape, arrows and paging keys. Earlier versions reported these keys as dispatched, but the provider page did not act on them.

The manifest permissions are unchanged.

## Lesson flow

1. A teacher adds **External activity** in the material editor, pastes a URL, and checks it.
2. Any lesson participant can open the activity launcher in a `SHARED` lesson.
3. Honey School asks the teacher extension to open the provider in a new tab.
4. The teacher clicks the Honey School extension action once in that provider tab. This explicit action is required by Chromium's `tabCapture` permission model.
5. Honey School returns to the lesson and publishes named screen-share video/audio tracks. These tracks are excluded from the generic screen-share stage. Chrome tab capture stops playing the captured tab's sound on the teacher's device, so the teacher's lesson page plays the captured audio track locally for the life of the session and stops it on stop/return.
6. Pointer, keyboard, drag, and scroll input from unlocked participants uses the dedicated `playsay-external-activity-v1` collaboration fast lane. If its send/ack is unavailable, the same event id is sent through LiveKit after a bounded delay; the host deduplicates before extension dispatch. The teacher's cursor is always blue and student cursors never are. Cursor positions remain droppable at a maximum UI rate of 30 Hz, and the position where a movement stops is always sent, while input and result messages are reliable up to the hard buffer limit. Wheel deltas are summed into one input packet per animation frame so high-frequency trackpad events do not build a reliable-message backlog. When the host extension is 0.1.9 or later, movement with a held button also reaches the provider. It is best-effort input at up to about 30 Hz, and the last position is always flushed before the release. This movement has no LiveKit fallback timer and no acknowledgement-timeout state. The host announces only a boolean drag capability in its state, never the extension version. Hover movement stays cursor-only. With a 0.1.8 host, input remains press/release only. The web client sends only version-1 protocol fields: the extension and the collaboration relay reject a command with any extra field, and the relay closes the socket on an invalid frame.

The activity capture is bounded to 1920×1080 at up to 30 fps regardless of the teacher's display. It is published with a `motion` content hint and resolution-preserving degradation at up to 30 fps, plus one lower simulcast layer of 960×540 that is also 30 fps. A lower limit on the only active layer slows the capture itself, so scrolling becomes jerky for the teacher too. The frame is shown contain-fitted, the same geometry that pointer mapping uses. Text stays legible under bandwidth pressure, and a single constrained student receives a lower layer instead of a stalled picture.

The teacher can reload the activity or close it with **Back to lesson**; closing applies to everyone. A student can launch an activity but cannot close a running one. Closing or opening a different activity tears down tracks, debugger attachment, and the extension-created tab. `STOPPED` and `HOST_IDLE` are ordered and session-scoped: a late idle event from the previous session cannot erase an immediate relaunch, while an authoritative host stop clears a still-unowned `REQUESTED` state created when a student launched before the teacher joined. A named video track from the trusted host is also authoritative evidence of `ACTIVE`, so a student-first request converges even if its separate lifecycle packet is missed; the student explicitly subscribes to a matching published track. Loss of the host video track clears the participant focus even while LiveKit still exposes a stale publication object.

## Status and recovery

The teacher status distinguishes these stages:

- opening the provider and checking the extension;
- extension acknowledged through the 0.1.6/0.1.7 `AWAITING_ACTION` event and waiting for the explicit bee action;
- capture starting;
- active sharing;
- a recoverable lifecycle failure;
- a recoverable input-only failure while video and session remain active.

On launch the teacher page sends a `PING` probe with `PREPARE`. If neither `EXTENSION_READY` nor `AWAITING_ACTION` arrives within about 2 seconds, the teacher sees `EXTENSION_NOT_DETECTED`. If the bridge answers, the 10-second acknowledgement budget applies. A later `AWAITING_ACTION` for the same session clears that error without a manual Retry. The detection timers are cleared as soon as the extension acknowledges the session. Version 0.1.8 and later include their package version in that acknowledgement. An older or unidentifiable package stops before capture with `EXTENSION_UPDATE_REQUIRED` instead of presenting a false active state with unusable provider input. Teacher lifecycle failures use only the stable codes `FEATURE_UNAVAILABLE`, `EXTENSION_NOT_DETECTED`, `EXTENSION_UPDATE_REQUIRED`, `TARGET_TAB_CLOSED`, `CAPTURE_PERMISSION_DENIED`, `CAPTURE_NOT_SUPPORTED`, `CAPTURE_START_FAILED`, and `EXTENSION_ERROR_UNKNOWN`. Input outcomes use `DISPATCHED`, `BRIDGE_UNAVAILABLE`, `STALE_SESSION`, `INPUT_DISABLED`, `TARGET_UNAVAILABLE`, `VIEWPORT_STALE`, `DEBUGGER_FAILED`, and web-only `ACK_TIMEOUT`. Input failure keeps capture active and shows localized Retry and Return controls plus a safe diagnostics export. Retry closes and cleans the stale attempt, creates a new session id/nonce, and ignores late events from the former session. Students never receive raw Chrome errors, the extension package version, nonce, target tab id, or stream id. An `ACTIVE` session without an attached media track remains covered by the connecting state instead of exposing a black interaction surface.

For `EXTENSION_NOT_DETECTED`, verify that the unpacked extension is installed and enabled, click **Reload** on its `chrome://extensions` card, reload the Honey School lesson page so its content script is present, and then use **Retry**. `CAPTURE_NOT_SUPPORTED` requires Chrome or Edge 116+; permission/start failures should be retried after checking browser permissions and reloading the extension. Return to lesson must remain available and leave the ordinary classroom usable.

## Security and privacy

- The extension has no `<all_urls>` host permission. Its content bridge is installed only on the current HoneySchool application and localhost origins.
- The exact bridge allowlist is `dev.online.honey.school`, `online.honey.school`, `online.honeyschool.ru`, `localhost`, and `127.0.0.1`; legacy `play-and-say.ru` application origins are intentionally excluded.
- Every page command is versioned and bound to a session id plus a random nonce.
- The service worker accepts commands only from the Honey School consumer tab that created the session.
- Pop-up tabs opened by a hosted provider are closed. Download behavior is denied and file chooser interception is enabled.
- Clipboard, upload, download, microphone, camera, and arbitrary popup operations are not exposed by the input protocol.
- The provider runs in the teacher's normal browser profile. Existing provider cookies, account state, and visible page content can therefore be shown to lesson participants; the editor displays this warning explicitly. Honey School does not read or manage provider credentials.
- Successful input is counted only in memory as aggregates. Bounded failure diagnostics may contain only session id, event id, stage, transport, stable result code, and timestamps. Provider URLs/content, pointer coordinates, key values, cookies, credentials, authorization data, tokens, and learner data are prohibited from browser export, metrics labels, and failure logs.

## Manual smoke matrix

Before production promotion, the dev web build contract and complete browser acceptance matrix must pass on `https://dev.online.honey.school/`. After a separately authorized promotion, repeat a bounded canary on both `https://online.honeyschool.ru/` and `https://online.honey.school/`. Record only the displayed extension version, stable status/result codes, lifecycle outcome, and non-sensitive build identity. Exercise the current extension version and confirm it on `chrome://extensions`. Teachers receive the newest version at rollout, so a live check with an older one is not required. Cover student-first launch before teacher connection, provider start, teacher and participant input with a returned result, Return to lesson, and immediate relaunch.

For each guaranteed provider, test with one teacher and three students in a group `SHARED` lesson:

1. Open the exact representative URL and perform the extension action.
2. Confirm video and site audio on all four clients, including the teacher who hosts the provider tab.
3. Click/select an answer from each participant and verify one shared state.
4. Test pointer movement, drag-and-drop, fast repeated clicks, typed text, keyboard input, and scroll; verify named cursors.
5. Lock students and verify only teacher input applies; then unlock.
6. Close the activity as the teacher and verify it closes for everyone; verify a student has no control that closes a running activity.
7. Close the provider tab and detach the debugger to verify localized error states.
8. Verify regular camera/screen-share UI does not treat the activity capture as a presentation share.

Representative URLs:

- LiveWorksheets: `https://www.liveworksheets.com/worksheet/en/english-second-language-esl/808929`
- LiveWorksheets regression for link insertion: `https://www.liveworksheets.com/worksheet/en/english-second-language-esl/710637`
- Wordwall: `https://wordwall.net/ru/resource/59640205`
- iSLCollective: `https://en.islcollective.com/english-esl-video-lessons/ordering-food/617641`
- TopWorksheets: `https://www.topworksheets.com/en/english-language/listening/there-is-there-are-lisntening-64106f5fa9cbb`
- JeopardyLabs: `https://jeopardylabs.com/play/there-isare-and-prepositions-of-place`

`PARALLEL` work mode intentionally does not start shared external activities and shows a localized instruction to switch to `SHARED`. Homework uses the ordinary external link and does not start capture.

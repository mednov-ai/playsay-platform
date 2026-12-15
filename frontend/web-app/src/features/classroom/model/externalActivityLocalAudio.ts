/**
 * Chrome tab capture redirects the captured tab's sound into the capture stream and stops
 * playing it on the teacher's device. Students hear it through the published track, so the
 * teacher has to play the captured track locally to hear the activity too.
 */
export function playExternalActivityAudioLocally(track: MediaStreamTrack): () => void {
  const element = document.createElement("audio");
  element.autoplay = true;
  element.srcObject = new MediaStream([track]);
  // Playback refusal must not break the shared activity; video and input keep working.
  void element.play()?.catch(() => undefined);
  return () => {
    element.pause();
    element.srcObject = null;
  };
}

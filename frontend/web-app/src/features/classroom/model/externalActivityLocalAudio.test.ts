// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playExternalActivityAudioLocally } from "./externalActivityLocalAudio";

describe("playExternalActivityAudioLocally", () => {
  const play = vi.fn(async () => undefined);
  const pause = vi.fn();

  beforeEach(() => {
    play.mockClear();
    pause.mockClear();
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
    vi.stubGlobal("MediaStream", class {
      constructor(public tracks: MediaStreamTrack[] = []) {}
      getTracks() { return this.tracks; }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("plays the captured tab audio for the teacher because Chrome silences the captured tab", () => {
    const track = { kind: "audio" } as MediaStreamTrack;

    const stop = playExternalActivityAudioLocally(track);

    expect(play).toHaveBeenCalledTimes(1);
    const playedElement = play.mock.contexts[0] as unknown as HTMLAudioElement;
    expect(playedElement.muted).toBe(false);
    expect((playedElement.srcObject as unknown as { tracks: MediaStreamTrack[] }).tracks).toEqual([track]);

    stop();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(playedElement.srcObject).toBeNull();
  });

  it("keeps the activity running when the browser refuses playback", async () => {
    play.mockRejectedValueOnce(new Error("NotAllowedError"));

    const stop = playExternalActivityAudioLocally({ kind: "audio" } as MediaStreamTrack);
    await Promise.resolve();

    expect(() => stop()).not.toThrow();
  });
});

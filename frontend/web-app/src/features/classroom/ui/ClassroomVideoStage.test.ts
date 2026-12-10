import { describe, expect, it } from "vitest";
import type { ScheduledLesson } from "../../../shared/api/playsay";
import {
  classroomCameraSlots,
  groupRosterSlots,
  cameraColumnArrangement,
  classroomExternalActivityVideo,
  classroomScreenShareTrack,
  classroomTabletSlots,
} from "./ClassroomVideoStage";

describe("classroomCameraSlots", () => {
  const participants = [
    { subject: "student-1", username: "student-one", displayName: "Student One" },
    { subject: "student-2", username: "student-two", displayName: "Student Two" },
  ] as ScheduledLesson["participants"];

  it("keeps expected students before the local teacher and carries presence", () => {
    const slots = classroomCameraSlots(
      [track("teacher-1", true)],
      participants,
      { "student-1": "ONLINE", "student-2": "CHECKING_DEVICES" },
      true,
    );

    expect(slots.map((slot) => slot.kind === "track" ? slot.trackRef.participant.identity : `${slot.subject}:${slot.state}`)).toEqual([
      "student-1:ONLINE",
      "student-2:CHECKING_DEVICES",
      "teacher-1",
    ]);
  });

  it("keeps roster cells stable across late join, reorder and reconnect", () => {
    for (const identities of [["student-2"], ["student-2", "student-1"], ["student-1"], ["student-1", "student-2"]]) {
      const cameras = [track("teacher", true), ...identities.map(id => track(id, false))];
      const teacher = { kind: "track" as const, trackRef: cameras[0] };
      const cells = groupRosterSlots([...participants, participants[0]], classroomCameraSlots(cameras, participants, {}, true), teacher);
      expect(cells.map(slot => slot.kind === "track" ? slot.trackRef.participant.identity : slot.subject)).toEqual(["student-1", "student-2", "teacher"]);
      expect(cells.filter(slot => slot.kind === "track")).toHaveLength(identities.length + 1);
    }
  });

  it("replaces an expected placeholder with the connected LiveKit participant", () => {
    const slots = classroomCameraSlots(
      [track("teacher-1", true), track("student-1", false)],
      participants,
      { "student-1": "CHECKING_DEVICES" },
      true,
    );

    expect(slots.filter((slot) => slot.kind === "placeholder").map((slot) => slot.subject)).toEqual(["student-2"]);
    expect(slots[0].kind === "track" && slots[0].trackRef.participant.identity).toBe("student-1");
  });

  it("does not expose expected participant presence to students", () => {
    const slots = classroomCameraSlots([track("student-1", true)], participants, {}, false);
    expect(slots).toHaveLength(1);
    expect(slots[0].kind).toBe("track");
  });

  it("uses the local teacher screen share when it is the active presentation", () => {
    const localScreenShare = track("teacher-1", true, "screen_share");

    expect(classroomScreenShareTrack([localScreenShare])).toBe(localScreenShare);
  });

  it("prefers a remote screen share when local and remote shares are both published", () => {
    const localScreenShare = track("teacher-1", true, "screen_share");
    const remoteScreenShare = track("student-1", false, "screen_share");

    expect(classroomScreenShareTrack([localScreenShare, remoteScreenShare])).toBe(remoteScreenShare);
  });

  it("keeps external activity capture out of the generic screen share stage", () => {
    const external = track("teacher-1", false, "screen_share", "playsay-external-activity-session-1-video");

    expect(classroomScreenShareTrack([external])).toBeUndefined();
  });

  it("shows one remote participant in external activity PiP and counts the rest", () => {
    const slots = classroomCameraSlots(
      [track("teacher-1", true), track("student-1", false), track("student-2", false)],
      participants,
      {},
      true,
    );

    const externalVideo = classroomExternalActivityVideo(slots);

    expect(externalVideo.featuredSlot?.kind).toBe("track");
    expect(externalVideo.featuredSlot?.kind === "track" && externalVideo.featuredSlot.trackRef.participant.identity).toBe("student-1");
    expect(externalVideo.additionalCount).toBe(1);
  });

  it("finds the teacher by exact authenticated identity and keeps other participants accessible", () => {
    const slots = classroomCameraSlots(
      [track("student-2", false), track("teacher-1", false), track("student-1", true)], [], {}, false,
    );
    const result = classroomTabletSlots(slots, "teacher-1");
    expect(result.teacherSlot?.kind === "track" && result.teacherSlot.trackRef.participant.identity).toBe("teacher-1");
    expect(result.localSlot?.kind === "track" && result.localSlot.trackRef.participant.identity).toBe("student-1");
    expect(result.otherSlots.map((slot) => slot.kind === "track" && slot.trackRef.participant.identity)).toEqual(["student-2"]);
  });

  it("never substitutes another remote for an absent or unknown teacher", () => {
    const slots = classroomCameraSlots([track("student-2", false), track("student-1", true)], [], {}, false);
    expect(classroomTabletSlots(slots, "teacher-1").teacherSlot).toBeUndefined();
    expect(classroomTabletSlots(slots, null).teacherSlot).toBeUndefined();
    expect(classroomTabletSlots(slots, null).otherSlots).toHaveLength(1);
  });
});

function track(identity: string, isLocal: boolean, source = "camera", trackName?: string) {
  return {
    participant: { identity, isLocal, sid: `${identity}-sid` },
    publication: { trackName },
    source,
  } as Parameters<typeof classroomCameraSlots>[0][number];
}

describe("camera column arrangement", () => {
  // 320 px wide, 4 px gaps, no minimum height: a full-width card is 200 px tall, two side by side are 158 × 98.75.
  const arrange = (count: number, height: number, current: Parameters<typeof cameraColumnArrangement>[5] = null) =>
    cameraColumnArrangement(count, 320, height, 4, 0, current);

  it.each([1, 2, 3])("stacks all %i cards when the full column fits exactly", count => {
    const height = count * 200 + (count - 1) * 4;
    expect(arrange(count, height)).toEqual({ stacked: count, columns: 1 });
    expect(arrange(count, height - 1)?.stacked ?? 0).toBeLessThan(count);
  });

  it("stacks the first cards and puts the rest side by side before falling back to a grid", () => {
    expect(arrange(4, 812)).toEqual({ stacked: 4, columns: 1 });
    expect(arrange(4, 811)).toEqual({ stacked: 2, columns: 2 });
    expect(arrange(4, 520)).toEqual({ stacked: 2, columns: 2 });
  });

  it("keeps the smallest card as large as possible and prefers stacking on a tie", () => {
    // One full-width card above a row of three (104 px wide) is smaller than the 2 × 2 grid (158 px wide).
    expect(arrange(4, 300)).toEqual({ stacked: 0, columns: 2 });
    // One full-width card above two rows of 158 px (405.5 px tall) equals the grid's smallest card, so stacking wins.
    expect(arrange(4, 406)).toEqual({ stacked: 1, columns: 2 });
  });

  it("returns null when no arrangement fits so the scrolling grid is used", () => {
    expect(arrange(1, 199)).toBeNull();
    expect(cameraColumnArrangement(4, 0, 900, 4, 0)).toBeNull();
    expect(cameraColumnArrangement(2, 64, 79, 4, 80)).toBeNull();
  });

  it("respects the minimum card height", () => {
    expect(cameraColumnArrangement(2, 64, 164, 4, 80)).toEqual({ stacked: 2, columns: 1 });
    expect(cameraColumnArrangement(2, 64, 163, 4, 80)).toEqual({ stacked: 0, columns: 2 });
  });

  it("does not oscillate at a fit boundary", () => {
    // Moving to larger cards needs a 2 px margin; moving to smaller cards happens at once.
    // Two full-width cards above a row of two need 506.75 px.
    expect(arrange(4, 508, { stacked: 1, columns: 2 })).toEqual({ stacked: 1, columns: 2 });
    expect(arrange(4, 509, { stacked: 1, columns: 2 })).toEqual({ stacked: 2, columns: 2 });
    expect(arrange(4, 506.9, { stacked: 2, columns: 2 })).toEqual({ stacked: 1, columns: 2 });
    expect(arrange(4, 507, { stacked: 2, columns: 2 })).toEqual({ stacked: 2, columns: 2 });
    for (const height of [507, 507.4, 508, 507.9]) {
      expect(arrange(4, height, { stacked: 2, columns: 2 })).toEqual({ stacked: 2, columns: 2 });
    }
  });

  it("ignores a current arrangement that no longer matches the roster", () => {
    expect(arrange(3, 900, { stacked: 2, columns: 2 })).toEqual({ stacked: 3, columns: 1 });
  });
});

import { describe, expect, it } from "vitest";
import { canPlayBackgroundVideo } from "./backgroundVideo";

describe("canPlayBackgroundVideo", () => {
  it("plays when the visitor has asked for nothing else", () => {
    expect(canPlayBackgroundVideo({ prefersReducedMotion: false, savesData: false })).toBe(true);
  });

  it("shows the still frame to a visitor who asked for reduced motion", () => {
    expect(canPlayBackgroundVideo({ prefersReducedMotion: true, savesData: false })).toBe(false);
  });

  it("shows the still frame to a visitor who is saving data", () => {
    expect(canPlayBackgroundVideo({ prefersReducedMotion: false, savesData: true })).toBe(false);
  });

  it("shows the still frame when both are set", () => {
    expect(canPlayBackgroundVideo({ prefersReducedMotion: true, savesData: true })).toBe(false);
  });
});

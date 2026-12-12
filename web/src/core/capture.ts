// Raw capture produced by running MediaPipe over the video. Plain arrays so it can be stored as JSON.

export interface VideoMeta {
  width: number;
  height: number;
  duration: number;
  fps: number;
  rotation: number;
  codec: string | null;
  fileName: string;
  fileSize: number;
}

export interface HandTrack {
  /** frames*21*3, world metres (MediaPipe camera axes: x right, y down, z away) */
  world: number[];
  /** frames*21*2, normalized image coordinates of the full frame */
  image: number[];
  /** frames, 0..1 tracking confidence (0 = not detected) */
  score: number[];
}

export interface RawCapture {
  version: 1;
  video: VideoMeta;
  sampleFps: number;
  /** sample times in seconds */
  times: number[];
  /** frames*33*3 world landmarks (camera axes, origin at hip centre) */
  poseWorld: number[];
  /** frames*33*2 normalized image landmarks */
  poseImage: number[];
  /** frames*33 visibility */
  poseVis: number[];
  /** frames: 1 if a pose was detected */
  posePresent: number[];
  hands: { L: HandTrack; R: HandTrack };
  /** pose model variant used */
  model: string;
}

export function frameCount(c: RawCapture) {
  return c.times.length;
}

export function emptyHandTrack(n: number): HandTrack {
  return { world: new Array(n * 63).fill(0), image: new Array(n * 42).fill(0), score: new Array(n).fill(0) };
}

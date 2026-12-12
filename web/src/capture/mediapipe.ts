// MediaPipe Tasks for Web: the same Pose Landmarker (Heavy) and Hand Landmarker models the HLD names,
// running in the browser on WebGL (GPU) with a CPU fallback. Weights come from /models/ (downloaded by
// the local server on first start), with Google's model storage as a fallback.
import { FilesetResolver, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';

export type PoseModel = 'heavy' | 'full' | 'lite';

const GOOGLE = 'https://storage.googleapis.com/mediapipe-models/';
const REMOTE: Record<string, string> = {
  'pose_landmarker_heavy.task': GOOGLE + 'pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task',
  'pose_landmarker_full.task': GOOGLE + 'pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  'pose_landmarker_lite.task': GOOGLE + 'pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  'hand_landmarker.task': GOOGLE + 'hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
};

export interface Landmarkers {
  poseVideo: PoseLandmarker;
  poseImage: PoseLandmarker;
  hand: HandLandmarker;
  delegate: 'GPU' | 'CPU';
  poseModel: PoseModel;
}

type Status = (msg: string, progress?: number) => void;

async function fetchWithProgress(url: string, onProgress?: (p: number) => void): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.byteLength;
    if (total && onProgress) onProgress(got / total);
  }
  const out = new Uint8Array(got);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

const modelCache = new Map<string, Promise<Uint8Array>>();
export function loadModel(name: string, onProgress?: (p: number) => void): Promise<Uint8Array> {
  if (!modelCache.has(name)) {
    const p = fetchWithProgress('models/' + name, onProgress).catch(async () => {
      // the local server could not download it: try the public model storage directly
      return fetchWithProgress(REMOTE[name], onProgress);
    });
    p.catch(() => modelCache.delete(name));
    modelCache.set(name, p);
  }
  return modelCache.get(name)!;
}

let fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>> | null = null;
let cached: Landmarkers | null = null;

export async function getLandmarkers(poseModel: PoseModel, status?: Status): Promise<Landmarkers> {
  if (cached && cached.poseModel === poseModel) return cached;
  if (cached) {
    cached.poseVideo.close();
    cached.poseImage.close();
    cached.hand.close();
    cached = null;
  }
  status?.('Загружаю MediaPipe (WASM)…');
  fileset ??= await FilesetResolver.forVisionTasks(new URL('mediapipe/wasm', document.baseURI).href.replace(/\/$/, ''));
  const poseName = `pose_landmarker_${poseModel}.task`;
  status?.('Загружаю модель позы…', 0);
  const poseBuf = await loadModel(poseName, (p) => status?.('Загружаю модель позы…', p));
  status?.('Загружаю модель рук…', 0);
  const handBuf = await loadModel('hand_landmarker.task', (p) => status?.('Загружаю модель рук…', p));
  const make = async (delegate: 'GPU' | 'CPU') => {
    const poseVideo = await PoseLandmarker.createFromOptions(fileset!, {
      baseOptions: { modelAssetBuffer: poseBuf, delegate },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    const poseImage = await PoseLandmarker.createFromOptions(fileset!, {
      baseOptions: { modelAssetBuffer: poseBuf, delegate },
      runningMode: 'IMAGE',
      numPoses: 2,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
    });
    const hand = await HandLandmarker.createFromOptions(fileset!, {
      baseOptions: { modelAssetBuffer: handBuf, delegate },
      runningMode: 'IMAGE',
      numHands: 1,
      minHandDetectionConfidence: 0.35,
      minHandPresenceConfidence: 0.35,
    });
    return { poseVideo, poseImage, hand, delegate, poseModel } as Landmarkers;
  };
  status?.('Запускаю модели…');
  try {
    cached = await make('GPU');
  } catch (e) {
    console.warn('GPU delegate failed, falling back to CPU', e);
    cached = await make('CPU');
  }
  return cached;
}

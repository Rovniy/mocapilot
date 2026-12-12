// Processing of one take: MediaPipe over the video, then the solve (smoothing, retarget, root, feet,
// hands and contacts), export to FBX and GLB, and saving everything into the project folder.
import { api } from './api';
import type { Project, Take } from './project';
import { takeFile } from './project';
import { getLandmarkers } from './capture/mediapipe';
import { runCapture, CaptureProgress } from './capture/run';
import type { RawCapture } from './core/capture';
import { solveBody, solveHands, FullSolve, SolveOptions } from './core/solve';
import { animationToFbx } from './export/fbxAnimation';
import { animationToGlb } from './export/glb';
import { trim } from './core/animation';
import { fovDeg, memory, poseModel, saveProject } from './state';

export type StageId = 'models' | 'pose' | 'body' | 'hands' | 'export' | 'save';
export const STAGES: { id: StageId; label: string }[] = [
  { id: 'models', label: 'Загрузка моделей MediaPipe' },
  { id: 'pose', label: 'Распознавание позы и рук по кадрам' },
  { id: 'body', label: 'Сглаживание, ретаргет на Mixamo, корень, стопы' },
  { id: 'hands', label: 'Пальцы и точки контакта' },
  { id: 'export', label: 'Экспорт FBX и GLB' },
  { id: 'save', label: 'Сохранение в проект' },
];

export interface StageUpdate {
  stage: StageId;
  progress?: number;
  message?: string;
  preview?: CaptureProgress;
}

const tick = () => new Promise((r) => setTimeout(r, 30));

export function solveOptions(p: Project): SolveOptions {
  return {
    heightOverride: p.heightCm ? p.heightCm / 100 : null,
    cameraHeight: p.plan?.camera.height_m ?? null,
    fovLongDeg: fovDeg(),
    footLock: true,
    plan: p.plan,
    edits: p.edits,
  };
}

export function solveCapture(p: Project, cap: RawCapture): FullSolve {
  const body = solveBody(cap, solveOptions(p));
  const { hands, report } = solveHands(body, p.plan, p.edits);
  return { body, hands, report };
}

export function exportRange(p: Project, s: FullSolve) {
  const fps = s.hands.anim.fps;
  const n = s.hands.anim.frames;
  const t = p.trim ?? { start: 0, end: (n - 1) / fps };
  return { start: Math.round(t.start * fps), end: Math.min(n - 1, Math.round(t.end * fps)) };
}

export function exportFbx(p: Project, s: FullSolve) {
  const r = exportRange(p, s);
  return animationToFbx(trim(s.hands.anim, r.start, r.end), { fileName: 'animation.fbx' });
}

export function exportGlb(p: Project, s: FullSolve) {
  const r = exportRange(p, s);
  return animationToGlb(trim(s.hands.anim, r.start, r.end), p.plan?.title || 'Mocapilot');
}

export async function processTake(
  p: Project,
  take: Take,
  video: HTMLVideoElement,
  file: Blob | null,
  opts: { signal: AbortSignal; onStage: (u: StageUpdate) => void },
): Promise<FullSolve> {
  const { signal, onStage } = opts;
  take.status = 'processing';
  take.error = undefined;
  await saveProject(p, 0);

  onStage({ stage: 'models', progress: 0 });
  const lm = await getLandmarkers(poseModel(), (message, progress) => onStage({ stage: 'models', message, progress }));
  onStage({ stage: 'models', progress: 1, message: lm.delegate === 'GPU' ? 'Работает на видеокарте (WebGL)' : 'Работает на процессоре: будет медленнее' });

  const cap = await runCapture(video, file, take.meta, lm, {
    signal,
    onProgress: (pr) => {
      const eta = pr.done > 5 ? ((pr.total - pr.done) * pr.elapsed) / pr.done : null;
      onStage({
        stage: 'pose',
        progress: pr.done / pr.total,
        message: `Кадр ${pr.done} из ${pr.total}` + (eta !== null ? ` · осталось ≈ ${Math.ceil(eta)} с` : '') + (pr.decoder === 'seek' ? ' · покадровая перемотка' : ''),
        preview: pr,
      });
    },
  });
  memory.captures.set(take.id, cap);
  const capSave = api.putFile(p.id, takeFile(take, 'capture.json'), JSON.stringify(cap));

  onStage({ stage: 'body', progress: 0 });
  await tick();
  const t0 = performance.now();
  const body = solveBody(cap, solveOptions(p));
  onStage({ stage: 'body', progress: 1, message: `${body.base.frames} кадров по 30 fps, рост ${Math.round(body.height * 100)} см` });
  await tick();
  onStage({ stage: 'hands', progress: 0 });
  await tick();
  const { hands, report } = solveHands(body, p.plan, p.edits);
  const solve: FullSolve = { body, hands, report };
  memory.solves.set(take.id, solve);
  onStage({ stage: 'hands', progress: 1, message: `Расчёт занял ${((performance.now() - t0) / 1000).toFixed(1)} с` });

  onStage({ stage: 'export', progress: 0 });
  await tick();
  const fbx = exportFbx(p, solve);
  onStage({ stage: 'export', progress: 0.5 });
  const glb = await exportGlb(p, solve);
  onStage({ stage: 'export', progress: 1, message: `FBX ${(fbx.byteLength / 1024).toFixed(0)} КБ · GLB ${(glb.byteLength / 1024).toFixed(0)} КБ` });

  onStage({ stage: 'save', progress: 0 });
  await Promise.all([capSave, api.putFile(p.id, takeFile(take, 'animation.fbx'), fbx), api.putFile(p.id, takeFile(take, 'animation.glb'), glb)]);
  take.status = 'done';
  take.processedAt = new Date().toISOString();
  take.score = report.score;
  await saveProject(p, 0);
  onStage({ stage: 'save', progress: 1 });
  return solve;
}

export async function loadCapture(p: Project, take: Take): Promise<RawCapture> {
  const m = memory.captures.get(take.id);
  if (m) return m;
  const cap = await api.getJson<RawCapture>(p.id, takeFile(take, 'capture.json'));
  memory.captures.set(take.id, cap);
  return cap;
}

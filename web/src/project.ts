import type { ShootingPlan } from './plan/schema';
import type { CheckResult } from './capture/check';
import type { VideoMeta } from './core/capture';
import type { ContactEdits } from './core/handsPass';
import { emptyEdits } from './core/handsPass';

export type TakeStatus = 'uploaded' | 'checked' | 'processing' | 'done' | 'error';

export interface Take {
  id: string;
  n: number;
  createdAt: string;
  videoFile: string;
  meta: VideoMeta;
  check: CheckResult | null;
  status: TakeStatus;
  error?: string;
  processedAt?: string;
  score?: number;
}

export interface Project {
  id: string;
  title: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  plan: ShootingPlan | null;
  planModel: string | null;
  planNotes: string[];
  takes: Take[];
  currentTake: string | null;
  edits: ContactEdits;
  heightCm: number | null;
  trim: { start: number; end: number } | null;
}

export function newProject(description: string): Project {
  const now = new Date();
  const id = now.toISOString().slice(0, 10) + '-' + Math.random().toString(36).slice(2, 8);
  return {
    id,
    title: description.trim().slice(0, 60) || 'Новая анимация',
    description,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    plan: null,
    planModel: null,
    planNotes: [],
    takes: [],
    currentTake: null,
    edits: emptyEdits(),
    heightCm: null,
    trim: null,
  };
}

export function currentTake(p: Project): Take | null {
  return p.takes.find((t) => t.id === p.currentTake) ?? p.takes[p.takes.length - 1] ?? null;
}

export function takeFile(t: Take, name: 'capture.json' | 'animation.fbx' | 'animation.glb') {
  return `${t.id}-${name}`;
}

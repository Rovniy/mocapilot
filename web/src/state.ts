import { api, ServerConfig } from './api';
import type { Project } from './project';
import type { RawCapture } from './core/capture';
import type { FullSolve } from './core/solve';
import { DEFAULT_MODEL } from './plan/llm';

export const app = {
  config: null as ServerConfig | null,
  online: false,
};

/** Data kept in memory between views (big objects are not re-fetched on every navigation). */
export const memory = {
  videoUrls: new Map<string, string>(),
  captures: new Map<string, RawCapture>(),
  solves: new Map<string, FullSolve>(),
  autoPlan: new Set<string>(),
};

export async function refreshConfig() {
  try {
    app.config = await api.config();
    app.online = true;
  } catch {
    app.online = false;
  }
  return app.config;
}

export const model = () => app.config?.model || DEFAULT_MODEL;
export const poseModel = () => app.config?.poseModel || 'heavy';
export const fovDeg = () => app.config?.fovDeg || 66;

const timers = new Map<string, number>();
export function saveProject(p: Project, delay = 250): Promise<void> {
  p.updatedAt = new Date().toISOString();
  clearTimeout(timers.get(p.id));
  return new Promise((resolve, reject) => {
    timers.set(
      p.id,
      window.setTimeout(() => {
        api.saveProject(p).then(() => resolve(), reject);
      }, delay),
    );
  });
}

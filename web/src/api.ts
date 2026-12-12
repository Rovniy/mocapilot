// Client for the local server API (projects, files, config, model status).
import type { Project } from './project';

const base = () => new URL('api/', document.baseURI).href;
const H = { 'X-Mocapilot': '1' };

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json()).error ?? msg;
    } catch {
      /* not json */
    }
    throw new Error(`Сервер: ${res.status} ${msg}`);
  }
  return res.json() as Promise<T>;
}

export interface ServerConfig {
  hasKey: boolean;
  keySource: 'env' | 'file' | 'none';
  keyHint: string;
  model?: string;
  poseModel?: 'heavy' | 'full' | 'lite';
  fovDeg?: number;
}

export const api = {
  health: () => fetch(base() + 'health').then((r) => j<{ ok: boolean; version: string; hasKey: boolean }>(r)),
  config: () => fetch(base() + 'config').then((r) => j<ServerConfig>(r)),
  saveConfig: (c: Partial<ServerConfig> & { apiKey?: string }) =>
    fetch(base() + 'config', { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(c) }).then((r) => j<ServerConfig>(r)),
  models: () => fetch(base() + 'models').then((r) => j<Record<string, { status: string; received?: number; total?: number }>>(r)),
  projects: () => fetch(base() + 'projects').then((r) => j<Project[]>(r)),
  project: (id: string) => fetch(base() + 'projects/' + id).then((r) => j<Project>(r)),
  saveProject: (p: Project) =>
    fetch(base() + 'projects/' + p.id, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(p) }).then((r) => j<{ ok: boolean }>(r)),
  deleteProject: (id: string) => fetch(base() + 'projects/' + id, { method: 'DELETE', headers: H }).then((r) => j<{ ok: boolean }>(r)),
  putFile: (id: string, name: string, body: Blob | ArrayBuffer | Uint8Array | string) =>
    fetch(base() + 'projects/' + id + '/files/' + name, { method: 'PUT', headers: H, body: body as BodyInit }).then((r) => j<{ ok: boolean; size: number }>(r)),
  fileUrl: (id: string, name: string) => base() + 'projects/' + id + '/files/' + name,
  getJson: <T>(id: string, name: string) => fetch(base() + 'projects/' + id + '/files/' + name).then((r) => j<T>(r)),
};

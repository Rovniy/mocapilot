// Shooting plan: the JSON the LLM must return. The schema lives in code; responses are validated
// with zod (structure) and validatePlan (cross-references and ranges).
import { z } from 'zod';
import { HAND_POSE_IDS, PROP_IDS, PROP_TEMPLATES, START_POSE_IDS } from '../core/library';

const handPose = z.enum(HAND_POSE_IDS as [string, ...string[]]);

export const PlanSchema = z.object({
  reply: z.string().describe('Короткая реакция на идею, 2-6 слов, например «Хорошая идея!»'),
  title: z.string().describe('Короткое название анимации, 2-5 слов'),
  motion_summary: z.string().describe('Короткое описание движения, одно-два предложения'),
  duration_s: z.number().describe('Ожидаемая длительность дубля в секундах, включая 2 секунды калибровки (до 30)'),
  locomotion: z.enum(['in_place', 'within_frame', 'pass_by']).describe('in_place: на месте; within_frame: перемещается в пределах кадра; pass_by: проход/проезд мимо камеры'),
  orientation: z.enum(['landscape', 'portrait']),
  resolution: z.enum(['720p', '1080p', '4k']),
  fps: z.number().int().describe('30 или 60'),
  camera: z.object({
    distance_m: z.number().describe('Расстояние от камеры до человека, метры'),
    height_m: z.number().describe('Высота камеры над полом, метры'),
    angle: z.enum(['front', 'three_quarter', 'side']),
    side: z.enum(['left', 'right']).describe('С какой стороны от человека стоит камера (для 3/4 и сбоку)'),
    placement_note: z.string().describe('Как поставить телефон, одно предложение'),
  }),
  in_frame: z.array(z.string()).describe('Что обязательно должно быть в кадре'),
  needs_hands: z.boolean(),
  needs_face: z.boolean(),
  extra_takes: z
    .array(z.object({ kind: z.enum(['hands_closeup', 'face_closeup']), instructions: z.string() }))
    .describe('Отдельные крупные дубли, если нужны руки или лицо'),
  start_pose: z.enum(START_POSE_IDS as [string, ...string[]]),
  props: z.array(
    z.object({
      template: z.enum(PROP_IDS as [string, ...string[]]),
      label: z.string(),
      contacts: z.array(
        z.object({
          point: z.string().describe('id точки контакта из шаблона'),
          hand: z.enum(['left', 'right']),
          phases: z.array(z.string()).describe('Имена фаз из hand_phases, в которых работает этот контакт'),
        }),
      ),
    }),
  ),
  hand_phases: z.array(
    z.object({
      name: z.string().describe('Короткий id фазы латиницей: reach, grip, drink, squeeze, release…'),
      label: z.string().describe('Название фазы по-русски'),
      hand: z.enum(['left', 'right', 'both']),
      pose: handPose,
      trigger: z.enum(['start', 'stop', 'move', 'peak', 'even']).describe(
        'Когда фаза начинается: start — с начала движения; stop — когда кисть останавливается (дотянулась до предмета); move — когда кисть снова начинает двигаться; peak — в пике скорости кисти (бросок, отпускание); even — равномерно между соседними',
      ),
    }),
  ),
  warnings: z.array(z.string()).describe('Что может пойти не так, простыми словами'),
  tips: z.array(z.string()).describe('Короткие советы по съёмке'),
});

export type ShootingPlan = z.infer<typeof PlanSchema>;
export type HandPhase = ShootingPlan['hand_phases'][number];
export type PlanProp = ShootingPlan['props'][number];

export interface PlanIssue {
  path: string;
  message: string;
}

/** Semantic checks beyond the JSON schema. Returns issues; empty means valid. */
export function validatePlan(p: ShootingPlan): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const range = (path: string, v: number, a: number, b: number) => {
    if (!(v >= a && v <= b)) issues.push({ path, message: `должно быть в диапазоне ${a}…${b}, получено ${v}` });
  };
  range('duration_s', p.duration_s, 2, 30);
  range('camera.distance_m', p.camera.distance_m, 1.2, 10);
  range('camera.height_m', p.camera.height_m, 0.2, 2.2);
  if (p.fps !== 30 && p.fps !== 60) issues.push({ path: 'fps', message: 'допустимо только 30 или 60' });
  const phaseNames = new Set(p.hand_phases.map((h) => h.name));
  p.props.forEach((pr, i) => {
    const t = PROP_TEMPLATES[pr.template];
    if (!t) {
      issues.push({ path: `props[${i}].template`, message: 'нет такого шаблона' });
      return;
    }
    pr.contacts.forEach((c, j) => {
      const pt = t.points.find((x) => x.id === c.point);
      if (!pt) issues.push({ path: `props[${i}].contacts[${j}].point`, message: `в шаблоне ${t.id} нет точки ${c.point}; есть: ${t.points.map((x) => x.id).join(', ')}` });
      else if (pt.limb !== 'hand') issues.push({ path: `props[${i}].contacts[${j}].point`, message: 'точки контакта в contacts только для рук' });
      c.phases.forEach((ph) => {
        if (!phaseNames.has(ph)) issues.push({ path: `props[${i}].contacts[${j}].phases`, message: `фазы ${ph} нет в hand_phases` });
      });
    });
  });
  return issues;
}

/** Clamp ranges and drop dangling references so a slightly-off plan is still usable. */
export function sanitizePlan(p: ShootingPlan): ShootingPlan {
  const q: ShootingPlan = structuredClone(p);
  const cl = (v: number, a: number, b: number) => Math.min(b, Math.max(a, Number.isFinite(v) ? v : a));
  q.duration_s = cl(q.duration_s, 2, 30);
  q.camera.distance_m = cl(q.camera.distance_m, 1.2, 10);
  q.camera.height_m = cl(q.camera.height_m, 0.2, 2.2);
  q.fps = q.fps >= 45 ? 60 : 30;
  const phaseNames = new Set(q.hand_phases.map((h) => h.name));
  q.props = q.props
    .filter((pr) => PROP_TEMPLATES[pr.template])
    .map((pr) => ({
      ...pr,
      contacts: pr.contacts
        .filter((c) => PROP_TEMPLATES[pr.template].points.some((x) => x.id === c.point && x.limb === 'hand'))
        .map((c) => ({ ...c, phases: c.phases.filter((ph) => phaseNames.has(ph)) })),
    }));
  return q;
}

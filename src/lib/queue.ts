import type { Task, TaskStatus } from './types';

// Pure queue state machine (renderer-side mirror; main process runs jobs).
export const canTransition = (from: TaskStatus, to: TaskStatus): boolean => {
  const allowed: Record<TaskStatus, TaskStatus[]> = {
    queued: ['running', 'cancelled', 'paused'],
    running: ['done', 'failed', 'cancelled'],
    done: [], failed: ['queued'], cancelled: ['queued'], paused: ['queued', 'cancelled'],
  };
  return allowed[from].includes(to);
};
export const nextQueued = (tasks: Task[]) => tasks.find(t => t.status === 'queued');
export const runningTask = (tasks: Task[]) => tasks.find(t => t.status === 'running');
export function transition(tasks: Task[], id: string, to: TaskStatus, patch: Partial<Task> = {}): Task[] {
  return tasks.map(t => (t.id === id && canTransition(t.status, to) ? { ...t, ...patch, status: to } : t));
}
export function moveTask(tasks: Task[], id: string, dir: -1 | 1): Task[] {
  const i = tasks.findIndex(t => t.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= tasks.length) return tasks;
  if (tasks[i].status !== 'queued' || tasks[j].status !== 'queued') return tasks;
  const copy = [...tasks];
  [copy[i], copy[j]] = [copy[j], copy[i]];
  return copy;
}

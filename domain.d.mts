export function validDomain(s: string): boolean;
export function publicTargets(env?: Record<string, string | undefined>): {
  domain: string | null;
  workersDev: boolean;
  routes: { pattern: string; custom_domain: true }[];
};
export const LOCAL_WORKER_NAME: string;
export function validWorkerName(s: string): boolean;
export function workerName(env?: Record<string, string | undefined>, opts?: { required?: boolean }): string;

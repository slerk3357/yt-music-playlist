export function validDomain(s: string): boolean;
export function publicTargets(env?: Record<string, string | undefined>): {
  domain: string | null;
  workersDev: boolean;
  routes: { pattern: string; custom_domain: true }[];
};

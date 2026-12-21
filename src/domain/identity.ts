const scenarioKey = 'rollforward-scenario-v1';
const headlessScenarioId = '00000000-0000-4000-8000-000000000001';

/** One browser profile shares a server scenario across its tabs; every command carries its own id. */
export function getScenarioId(): string {
  if (typeof localStorage === 'undefined') return headlessScenarioId;

  const existing = localStorage.getItem(scenarioKey);
  if (existing) return existing;

  const created = crypto.randomUUID();
  localStorage.setItem(scenarioKey, created);
  return created;
}

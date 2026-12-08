/** Home Assistant REST calls with the demo's stored token, for the test scripts. */
import { readFileSync } from 'node:fs';

export function haClient(credentialsFile: string) {
  const { url, token } = JSON.parse(readFileSync(credentialsFile, 'utf8')) as { url: string; token: string };
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  return {
    async call(domain: string, service: string, data: Record<string, unknown> = {}): Promise<void> {
      const res = await fetch(`${url}/api/services/${domain}/${service}`, { method: 'POST', headers, body: JSON.stringify(data) });
      if (!res.ok) throw new Error(`${domain}.${service}: HTTP ${res.status}`);
    },
    async state(entityId: string): Promise<string | undefined> {
      const res = await fetch(`${url}/api/states/${entityId}`, { headers });
      return res.ok ? ((await res.json()) as { state: string }).state : undefined;
    },
    /** Stops or resumes the demo simulation (every automation). */
    simulation(on: boolean): Promise<void> {
      return this.call('automation', on ? 'turn_on' : 'turn_off', { entity_id: 'all' });
    },
  };
}

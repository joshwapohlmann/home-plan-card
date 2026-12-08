import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { credentialsArg, instancePaths } from '../demo/paths.ts';

// Expected directories: the XDG Base Directory Specification's defaults and its rule that a
// relative or empty value is ignored.
test('defaults under HOME, absolute XDG variables win, relative ones are ignored', () => {
  const p = instancePaths({ HOME: '/h' });
  assert.deepEqual([p.config, p.data, p.state, p.cache], ['/h/.config/home-plan', '/h/.local/share/home-plan', '/h/.local/state/home-plan', '/h/.cache/home-plan']);
  const q = instancePaths({ HOME: '/h', XDG_CONFIG_HOME: '/c', XDG_DATA_HOME: 'rel', XDG_STATE_HOME: '', XDG_CACHE_HOME: '/k' });
  assert.deepEqual([q.config, q.data, q.state, q.cache], ['/c/home-plan', '/h/.local/share/home-plan', '/h/.local/state/home-plan', '/k/home-plan']);
  assert.equal(q.demoCredentials, '/c/home-plan/demo/credentials.json');
  assert.equal(q.demoConfig, '/h/.local/share/home-plan/demo/config');
});

// Oracle: demo/paths.sh run by sh must agree with demo/paths.ts for the same environment.
test('the shell resolver agrees with the TypeScript one', () => {
  for (const env of [{ HOME: '/h' }, { HOME: '/h', XDG_CONFIG_HOME: '/c', XDG_DATA_HOME: 'rel', XDG_STATE_HOME: '/s', XDG_CACHE_HOME: '' }]) {
    const out = execFileSync('sh', ['-c', '. ./demo/paths.sh; printf "%s\\n" "$HP_CONFIG" "$HP_DATA" "$HP_STATE" "$HP_CACHE" "$HP_DEMO_CREDENTIALS" "$HP_DEMO_LISTEN" "$HP_REAL_PLAN" "$HP_BACKUPS" "$HP_DEMO_CONFIG" "$HP_DEMO_REAL_CARD"'], { env, encoding: 'utf8' });
    const p = instancePaths(env);
    assert.deepEqual(out.trim().split('\n'), [p.config, p.data, p.state, p.cache, p.demoCredentials, p.demoListen, p.realPlan, p.backups, p.demoConfig, p.demoRealCard]);
  }
});

test('a leading .json argument is the credentials file, else the demo one', () => {
  assert.deepEqual(credentialsArg(['x/creds.json', 'heating']), ['x/creds.json', ['heating']]);
  const [file, rest] = credentialsArg(['heating']);
  assert.match(file, /home-plan\/demo\/credentials\.json$/);
  assert.deepEqual(rest, ['heating']);
});

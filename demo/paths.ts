/**
 * Where the demo scripts keep instance data: the XDG base directories, each under home-plan/,
 * never inside the checkout. demo/paths.sh resolves the same directories for the shell scripts.
 * [impl->dsn~instance-data-xdg~1]
 */
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

type Env = Record<string, string | undefined>;

/** An XDG variable's directory; unset, empty or relative falls back to the default under $HOME, as the XDG specification says. */
const xdg = (env: Env, name: string, fallback: string): string => {
  const v = env[name];
  return v && isAbsolute(v) ? v : join(env.HOME || homedir(), fallback);
};

export function instancePaths(env: Env = process.env) {
  const config = join(xdg(env, 'XDG_CONFIG_HOME', '.config'), 'home-plan');
  const data = join(xdg(env, 'XDG_DATA_HOME', '.local/share'), 'home-plan');
  const state = join(xdg(env, 'XDG_STATE_HOME', '.local/state'), 'home-plan');
  const cache = join(xdg(env, 'XDG_CACHE_HOME', '.cache'), 'home-plan');
  return {
    config,
    data,
    state,
    cache,
    /** The demo's login and long-lived token, mode 600. */
    demoCredentials: join(config, 'demo', 'credentials.json'),
    /** The further address demo/start publishes the demo on. */
    demoListen: join(config, 'demo', 'listen'),
    /** A user's card YAML for the "Real plan" dashboard. */
    realPlan: join(data, 'real-plan.yaml'),
    backups: join(data, 'backups'),
    /** The demo Home Assistant's /config, and the real plan converted to JSON beside it. */
    demoConfig: join(data, 'demo', 'config'),
    demoRealCard: join(data, 'demo', 'real-card.json'),
    /** A separate Home Assistant for checks that must not touch the demo. */
    evalConfig: join(data, 'eval', 'config'),
    evalCredentials: join(config, 'eval', 'credentials.json'),
    runs: join(state, 'runs'),
    quarantine: join(state, 'quarantine'),
    browsers: join(cache, 'browser'),
  };
}

export const paths = instancePaths();

const stamp = (d = new Date()): string => d.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/** A new folder for one run's evidence: state/runs/<name>-<time>/. */
export function runDir(name: string): string {
  const dir = join(paths.runs, `${name}-${stamp()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The browser profile for one credentials file, so each Home Assistant keeps its own login: cache/browser/<hash of the file's path>/. */
export const browserProfile = (credentialsFile: string): string =>
  join(paths.browsers, createHash('sha256').update(resolve(credentialsFile)).digest('hex').slice(0, 12));

/** Splits off a leading credentials argument (a .json file); without one, the demo's credentials. */
export function credentialsArg(args: readonly string[]): [string, string[]] {
  return args[0]?.endsWith('.json') ? [args[0], args.slice(1)] : [paths.demoCredentials, [...args]];
}

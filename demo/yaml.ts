/** Minimal YAML writer for plain data: mappings, lists, strings, numbers, booleans. */

type Value = string | number | boolean | null | Value[] | { [key: string]: Value | undefined };

const scalar = (v: string | number | boolean | null): string =>
  typeof v === 'string' ? JSON.stringify(v) : String(v);

const isScalar = (v: Value): v is string | number | boolean | null => v === null || typeof v !== 'object';

/** Lists of numbers (points) are written inline as [x, y]. */
const inline = (v: Value): boolean => Array.isArray(v) && v.every((x) => typeof x === 'number');

function block(v: Value, indent: string): string {
  if (Array.isArray(v)) {
    if (v.length === 0) return ' []';
    return v
      .map((item) => {
        if (isScalar(item) || inline(item)) return `\n${indent}- ${flow(item)}`;
        // First key of a mapping item goes on the dash line.
        const body = block(item, indent + '  ');
        return `\n${indent}-${body.replace(/^\n\s*/, ' ')}`;
      })
      .join('');
  }
  if (isScalar(v)) return ` ${scalar(v)}`;
  const entries = Object.entries(v).filter(([, x]) => x !== undefined) as [string, Value][];
  if (entries.length === 0) return ' {}';
  return entries
    .map(([key, x]) => {
      const k = /^[A-Za-z0-9_.-]+$/.test(key) ? key : JSON.stringify(key);
      return isScalar(x) || inline(x) ? `\n${indent}${k}: ${flow(x)}` : `\n${indent}${k}:${block(x, indent + '  ')}`;
    })
    .join('');
}

function flow(v: Value): string {
  if (isScalar(v)) return scalar(v);
  if (Array.isArray(v)) return `[${v.map(flow).join(', ')}]`;
  return `{${Object.entries(v)
    .filter(([, x]) => x !== undefined)
    .map(([k, x]) => `${JSON.stringify(k)}: ${flow(x as Value)}`)
    .join(', ')}}`;
}

export function toYaml(v: Value): string {
  return block(v, '').replace(/^\n/, '').replace(/^ /, '') + '\n';
}

export type { Value };

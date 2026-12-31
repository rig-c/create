import { posix } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkNoDuplicateKeys } from './packages-upgrade-json.ts';
import {
  absolute, fail, hex64, isBuildWrapperRole, isRunRecordOutputName, isRunSpec, relativeRunPath, runArgvProblem,
  RIGC_INPUT_ROLES, RIGC_REQUIRED_ROLES, RIGC_RENDER_INPUT_ROLES, RIGC_RENDER_REQUIRED_ROLES,
  RUN_SPECS, type RunSpec,
} from './run-record-spec.ts';
import type { Json, JsonObject } from './templates.ts';

const isObject = (value: Json | undefined): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const RIG_RUN_2_CHECK_KEYS = ['spec', 'package', 'command', 'started_at', 'finished_at', 'outputs', 'argv'] as const;
const RIG_RUN_2_BUILD_KEYS = ['spec', 'package', 'command', 'started_at', 'finished_at', 'config', 'outputs', 'argv'] as const;
const RIG_RUN_3_BUILD_KEYS = ['spec', 'package', 'command', 'started_at', 'finished_at', 'config', 'inputs', 'outputs', 'argv'] as const;
const RIG_RUN_3_WRAPPER_KEYS = [...RIG_RUN_3_BUILD_KEYS.slice(0, -2), 'wrapper_pngs', 'outputs', 'argv'];
const PARTS_BUILD_OPTIONAL_ROLES = ['head', 'requirements', 'environment', 'wind-band'] as const;
const TOP_KEYS: Record<Exclude<RunSpec, 'rig-run/2'>, readonly string[]> = {
  'rig-run/1': ['spec', 'package', 'command', 'started_at', 'finished_at', 'config', 'outputs'],
  'rig-run/3': RIG_RUN_3_BUILD_KEYS,
  'rigc-run/1': ['spec', 'package', 'command', 'started_at', 'finished_at', 'inputs', 'outputs'],
  'rigc-run/2': ['spec', 'package', 'command', 'argv', 'started_at', 'finished_at', 'inputs', 'outputs'],
};
const ASSEMBLE_RUN_KEYS = ['spec', 'package', 'command', 'started_at', 'finished_at', 'config', 'inputs', 'outputs'];
const ASSEMBLE_INPUT_ROLES = ['source', 'full', 'head'];
const ASSEMBLE_WRAPPER_KEYS = [...ASSEMBLE_RUN_KEYS.slice(0, -1), 'wrapper_pngs', 'outputs'];

const runTimestamp = (value: Json | undefined): value is string =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

function validatePartsBuildInputs(inputs: Json | undefined, path: string): string[] {
  if (!Array.isArray(inputs)) fail('RUN_RECORD_MALFORMED', path, 'inputs must be an array');
  const wrapperRoles: string[] = [];
  const roles = inputs.map((input, index) => {
    const at = `${path}[${index}]`;
    if (!isObject(input) || !isDeepStrictEqual(Object.keys(input), ['role', 'path', 'sha256'])
      || !relativeRunPath(input.path) || input.path.includes('\0') || !hex64(input.sha256)) {
      fail('RUN_RECORD_MALFORMED', at, 'input entry must have keys role, path, sha256 in that order with a relative path and 64-hex sha256');
    }
    if (typeof input.role === 'string' && isBuildWrapperRole(input.role)
      && posix.basename(input.path) === 'layers.json') {
      wrapperRoles.push(input.role);
    }
    return input.role;
  });

  // Parts STABILITY orders the primary CLI inputs first, then each --alt tuple in CLI order.
  let next = 0;
  const expectRole = (expected: string): void => {
    if (next === roles.length) fail('RUN_RECORD_ROLE_INVALID', path, `missing required input role ${expected}`);
    if (roles[next] !== expected) {
      fail('RUN_RECORD_ROLE_INVALID', `${path}[${next}].role`, `expected input role ${expected}, got ${JSON.stringify(roles[next])}`);
    }
    next++;
  };
  expectRole('source');
  expectRole('full');
  for (const role of PARTS_BUILD_OPTIONAL_ROLES) {
    if (roles[next] === role) next++;
  }
  for (let alt = 0; next < roles.length; alt++) {
    expectRole(`alt[${alt}].source`);
    expectRole(`alt[${alt}].full`);
    if (roles[next] === `alt[${alt}].head`) next++;
  }
  return wrapperRoles;
}

function validateWrapperPngs(rows: Json | undefined, path: string, roles: readonly string[]): void {
  if (!Array.isArray(rows)) fail('RUN_RECORD_MALFORMED', path, 'wrapper_pngs must be an array');
  let previousRole = -1;
  let previousPath = '';
  for (const [index, row] of rows.entries()) {
    const at = `${path}[${index}]`;
    if (!isObject(row) || !isDeepStrictEqual(Object.keys(row), ['role', 'path', 'sha256'])
      || typeof row.role !== 'string'
      || typeof row.path !== 'string' || !row.path || absolute(row.path)
      || /^[a-z]:/i.test(row.path) || row.path.includes('\\') || row.path.includes('\0')
      || row.path.split('/').some(segment => segment === '' || segment === '.' || segment === '..')
      || !hex64(row.sha256)) {
      fail('RUN_RECORD_MALFORMED', at, 'expected role, a canonical manifest-relative path and a lowercase SHA-256 in that order');
    }
    const role = roles.indexOf(row.role);
    if (role < 0) fail('RUN_RECORD_MALFORMED', at, `role ${JSON.stringify(row.role)} does not name an allowed wrapper input`);
    if (role < previousRole || (role === previousRole && row.path <= previousPath)) {
      fail('RUN_RECORD_MALFORMED', at, 'rows must sort by wrapper input order and then by path in UTF-16 code-unit order, without duplicates');
    }
    previousRole = role;
    previousPath = row.path;
  }
}

export function validateRunRecord(
  bytes: Buffer,
  path: string,
  options: { allowAssembleInputs?: boolean; specs?: readonly RunSpec[] } = {},
): { spec: RunSpec; record: JsonObject } {
  let parsed: Json;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    parsed = JSON.parse(text) as Json;
    checkNoDuplicateKeys(text);
  }
  catch { fail('RUN_RECORD_MALFORMED', path, 'expected valid UTF-8 JSON'); }
  if (!isObject(parsed)) fail('RUN_RECORD_MALFORMED', path, 'expected a JSON object');
  const allowed = options.specs ?? RUN_SPECS;
  if (!isRunSpec(parsed.spec) || !allowed.includes(parsed.spec)) {
    fail('RUN_RECORD_SPEC_UNKNOWN', `${path}.spec`, `unknown producer run spec ${JSON.stringify(parsed.spec ?? null)}; expected ${allowed.join(' or ')}`);
  }
  const spec = parsed.spec;
  const assembleInputs = options.allowAssembleInputs && spec === 'rig-run/1' && parsed.command === 'assemble' && Object.hasOwn(parsed, 'inputs');
  const wrapperPngs = Object.hasOwn(parsed, 'wrapper_pngs');
  const baseKeys = assembleInputs
    ? (wrapperPngs ? ASSEMBLE_WRAPPER_KEYS : ASSEMBLE_RUN_KEYS)
    : spec === 'rig-run/2'
      ? (parsed.command === 'build' || (parsed.command !== 'check' && Object.hasOwn(parsed, 'config')) ? RIG_RUN_2_BUILD_KEYS : RIG_RUN_2_CHECK_KEYS)
      : spec === 'rig-run/3' && wrapperPngs ? RIG_RUN_3_WRAPPER_KEYS : TOP_KEYS[spec];
  const hasRoute = (spec === 'rig-run/1' || spec === 'rig-run/3') && Object.hasOwn(parsed, 'route');
  // The route describes the producer command, so its slot follows command in both specs.
  const keys = hasRoute ? [...baseKeys.slice(0, 3), 'route', ...baseKeys.slice(3)] : baseKeys;
  const partsInput = (spec === 'rig-run/1' && parsed.command === 'rig' || spec === 'rig-run/2' && parsed.command === 'check')
    && Object.hasOwn(parsed, 'parts_input');
  const actualKeys = Object.keys(parsed);
  if ((hasRoute && actualKeys[actualKeys.indexOf('command') + 1] !== 'route')
    || !isDeepStrictEqual(actualKeys.filter(key => !partsInput || key !== 'parts_input'), [...keys])) {
    fail('RUN_RECORD_MALFORMED', path, `keys must be in published ${spec} order (${keys.join(', ')})`);
  }
  if (hasRoute && parsed.route !== 'see-through' && parsed.route !== 'layered-file') {
    fail('RUN_RECORD_MALFORMED', `${path}.route`, 'expected see-through or layered-file');
  }
  if (partsInput) {
    const input = parsed.parts_input;
    if (!isObject(input) || !isDeepStrictEqual(Object.keys(input), ['path', 'sha256'])
      || !(input.path === '.' || relativeRunPath(input.path)) || !hex64(input.sha256)) {
      fail('RUN_RECORD_MALFORMED', `${path}.parts_input`, 'parts_input must have a receipt-relative path and 64-hex sha256');
    }
  }
  const pkg = parsed.package;
  if (!isObject(pkg) || !isDeepStrictEqual(Object.keys(pkg), ['name', 'version'])) {
    fail('RUN_RECORD_MALFORMED', `${path}.package`, 'package must have keys name, version in that order');
  }
  const expectedNames = spec.startsWith('rig-run/') ? ['@rig-c/parts'] : ['@rig-c/core', 'rig-c'];
  if (typeof pkg.name !== 'string' || !expectedNames.includes(pkg.name) || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    fail('RUN_RECORD_MALFORMED', `${path}.package`, `expected package.name ${expectedNames.map(name => JSON.stringify(name)).join(' or ')} and a nonempty version`);
  }
  const validCommand = spec === 'rig-run/1'
    ? (parsed.command === 'rig' || parsed.command === 'assemble')
    : spec === 'rig-run/2'
      ? (parsed.command === 'check' || parsed.command === 'build')
      : spec === 'rig-run/3' || spec === 'rigc-run/1'
        ? parsed.command === 'build'
        : parsed.command === 'render';
  if (!validCommand) {
    fail('RUN_RECORD_MALFORMED', `${path}.command`, `invalid ${spec} command ${JSON.stringify(parsed.command ?? null)}`);
  }
  if (!runTimestamp(parsed.started_at)) fail('RUN_RECORD_MALFORMED', `${path}.started_at`, 'expected a UTC ISO-8601 millisecond timestamp ending in Z');
  if (!runTimestamp(parsed.finished_at)) fail('RUN_RECORD_MALFORMED', `${path}.finished_at`, 'expected a UTC ISO-8601 millisecond timestamp ending in Z');

  if (spec === 'rig-run/1' || spec === 'rig-run/3' || (spec === 'rig-run/2' && parsed.command === 'build')) {
    const config = parsed.config;
    if (!isObject(config) || !isDeepStrictEqual(Object.keys(config), ['path', 'sha256']) || !relativeRunPath(config.path) || !hex64(config.sha256)) {
      fail('RUN_RECORD_MALFORMED', `${path}.config`, 'config must have relative path and 64-hex sha256 in that order');
    }
    if (spec === 'rig-run/3') {
      const wrapperRoles = validatePartsBuildInputs(parsed.inputs, `${path}.inputs`);
      if (wrapperPngs) validateWrapperPngs(parsed.wrapper_pngs, `${path}.wrapper_pngs`, wrapperRoles);
    }
    if (assembleInputs) {
      const inputs = parsed.inputs;
      if (!Array.isArray(inputs) || inputs.length < 2 || inputs.length > ASSEMBLE_INPUT_ROLES.length) {
        fail('RUN_RECORD_MALFORMED', `${path}.inputs`, 'expected source, full and optional head inputs');
      }
      for (const [index, input] of inputs.entries()) {
        if (!isObject(input) || !isDeepStrictEqual(Object.keys(input), ['role', 'path', 'sha256']) || input.role !== ASSEMBLE_INPUT_ROLES[index]
          || !(input.path === '.' || relativeRunPath(input.path)) || !hex64(input.sha256)) {
          fail('RUN_RECORD_MALFORMED', `${path}.inputs[${index}]`, `expected role ${ASSEMBLE_INPUT_ROLES[index]}, a working-directory-relative path and 64-hex sha256 in that order`);
        }
      }
      if (wrapperPngs) validateWrapperPngs(parsed.wrapper_pngs, `${path}.wrapper_pngs`, ['full', 'head']);
    }
  } else if (spec === 'rigc-run/1' || spec === 'rigc-run/2') {
    const roles = spec === 'rigc-run/1' ? RIGC_INPUT_ROLES : RIGC_RENDER_INPUT_ROLES;
    const requiredRoles = spec === 'rigc-run/1' ? RIGC_REQUIRED_ROLES : RIGC_RENDER_REQUIRED_ROLES;
    const inputs = parsed.inputs;
    if (!Array.isArray(inputs)) fail('RUN_RECORD_MALFORMED', `${path}.inputs`, 'inputs must be an array');
    const seenRoles = new Set<string>();
    let prevRoleOrder = -1;
    let prevPath = '';
    for (const [i, item] of inputs.entries()) {
      const itemPath = `${path}.inputs[${i}]`;
      if (!isObject(item)) fail('RUN_RECORD_MALFORMED', itemPath, 'input entry must be an object');
      if (typeof item.role !== 'string' || !(roles as readonly string[]).includes(item.role)) {
        fail('RUN_RECORD_ROLE_INVALID', `${itemPath}.role`, `unknown input role ${JSON.stringify(item.role ?? null)}; expected one of ${roles.join(', ')}`);
      }
      if (!isDeepStrictEqual(Object.keys(item), ['role', 'path', 'sha256']) || !relativeRunPath(item.path) || !hex64(item.sha256)) {
        fail('RUN_RECORD_MALFORMED', itemPath, 'input entry must have keys role, path, sha256 in that order with a relative path and 64-hex sha256');
      }
      const roleOrder = (roles as readonly string[]).indexOf(item.role);
      if (roleOrder < prevRoleOrder) {
        fail('RUN_RECORD_ROLE_INVALID', `${itemPath}.role`, `input roles must sort in fixed order (${roles.join(', ')})`);
      }
      if (roleOrder === prevRoleOrder) {
        if (spec === 'rigc-run/2') fail('RUN_RECORD_ROLE_INVALID', `${itemPath}.role`, `duplicate input role ${item.role}`);
        if (!(prevPath < item.path)) fail('RUN_RECORD_MALFORMED', `${itemPath}.path`, 'inputs with the same role must sort by path in UTF-16 code-unit order');
      }
      seenRoles.add(item.role);
      prevRoleOrder = roleOrder;
      prevPath = item.path;
    }
    for (const required of requiredRoles) {
      if (!seenRoles.has(required)) {
        fail('RUN_RECORD_ROLE_INVALID', `${path}.inputs`, `${spec} requires input role ${required}`);
      }
    }
  }

  const hasArgv = spec === 'rig-run/2' || spec === 'rig-run/3' || spec === 'rigc-run/2';
  if (hasArgv) {
    const argvProblem = runArgvProblem(parsed.argv, spec, String(parsed.command));
    if (argvProblem) fail('RUN_RECORD_MALFORMED', `${path}.argv`, argvProblem);
  }

  const outputs = parsed.outputs;
  if (!Array.isArray(outputs) || outputs.length === 0) {
    fail('RUN_RECORD_MALFORMED', `${path}.outputs`, 'outputs must be a nonempty array');
  }
  let prevOutputPath = '';
  for (const [i, out] of outputs.entries()) {
    const outPath = `${path}.outputs[${i}]`;
    if (!isObject(out) || !isDeepStrictEqual(Object.keys(out), ['path', 'sha256']) || !relativeRunPath(out.path) || !hex64(out.sha256)) {
      fail('RUN_RECORD_MALFORMED', outPath, 'output entry must have keys path, sha256 in that order with a relative path and 64-hex sha256');
    }
    if (hasArgv && (out.path.split('/').includes('..') || isRunRecordOutputName(out.path))) {
      fail('RUN_RECORD_MALFORMED', `${outPath}.path`, `${spec} output path must stay within the output directory and exclude run records`);
    }
    if (i > 0 && !(prevOutputPath < out.path)) {
      fail('RUN_RECORD_MALFORMED', `${outPath}.path`, 'outputs must sort by path in UTF-16 code-unit order');
    }
    prevOutputPath = out.path;
  }

  return { spec, record: parsed };
}

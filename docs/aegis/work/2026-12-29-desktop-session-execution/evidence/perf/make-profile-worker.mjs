import { readFileSync, writeFileSync } from 'node:fs'
const source = 'rsh/Tests/benchmarks/.dsh-build/session-open/session-open.worker.js'
const target = 'rsh/Tests/benchmarks/.dsh-build/session-open/session-open-profile.worker.js'
const input = readFileSync(source, 'utf8')
const needle = '\treport = await host.measure();'
const replacement = [
  "\tconst inspector = await import('node:inspector');",
  "\tconst { writeFileSync } = await import('node:fs');",
  "\tconst session = new inspector.Session();",
  "\tsession.connect();",
  "\tconst post = (method, params = {}) => new Promise((resolve, reject) => session.post(method, params, (error, result) => error == null ? resolve(result) : reject(error)));",
  "\tawait post('Profiler.enable');",
  "\tawait post('Profiler.setSamplingInterval', { interval: 100 });",
  "\tawait post('Profiler.start');",
  "\treport = await host.measure();",
  "\tconst { profile } = await post('Profiler.stop');",
  "\twriteFileSync(process.env.SESSION_OPEN_PROFILE, JSON.stringify(profile));",
  "\tsession.disconnect();",
].join('\n')
if (!input.includes(needle)) throw new Error('measure call site not found')
writeFileSync(target, input.replace(needle, replacement))
process.stdout.write(`${target}\n`)

import { NativeHost, NativeScope, resolveInstallation, type NativePlugin, type NativeServices } from '@redspark/rsh-native-runtime'
import { plugin as skillsPlugin } from '@redspark/rsh-skill/native'
import type { SkillLookupOptions, SkillRegistration } from '@redspark/rsh-skill/types'
import type { FileSystemOperations, FsObservation, FsTarget } from '@redspark/rsh-fs/native'
import { plugin as fsPlugin } from '@redspark/rsh-fs-local/native'
import { plugin as provider } from '../src/native.ts'

/** Mount the Native filesystem provider and its selected skill catalog in one test scope. */
export async function mountFilesystemSkills(config: unknown, fs?: FileSystemOperations) {
  const scope = new NativeScope()
  const listeners = new Set<() => void>()
  let service: NativeServices['skills'] | undefined
  const probe: NativePlugin = {
    apiVersion: 1, name: 'filesystem-skills-test-consumer', targets: ['host'],
    requires: ['skills'], provides: [],
    resolve: () => (context) => {
      service = context.require('skills')
      context.on('skills/change', () => { for (const listener of listeners) listener() })
    },
  }
  const filesystem: NativePlugin = fs === undefined ? fsPlugin : {
    apiVersion: 1, name: 'filesystem-skills-test-backend', targets: ['host'], requires: [], provides: ['fs'],
    resolve: () => (context) => { context.provide('fs', fs) },
  }
  const entry = { plugin: provider, scope, config }
  const host = new NativeHost(resolveInstallation([
    { plugin: probe, scope, config: undefined },
    { plugin: skillsPlugin, scope, config: undefined },
    { plugin: filesystem, scope, config: fs === undefined ? { cwd: process.cwd() } : undefined },
    entry,
  ], 'host'))
  await host.start()
  if (service === undefined) { await host.stop(); throw new Error('Native skills are unavailable') }
  const skills = service
  return {
    host,
    skills: {
      list: (options: SkillLookupOptions = {}) => skills.list({ ...options, scope }),
      snapshot: (options: SkillLookupOptions = {}) => skills.snapshot({ ...options, scope }),
      register: (skill: SkillRegistration) => skills.register(scope, skill),
      get: (name: string, options: SkillLookupOptions = {}) => skills.get(name, { ...options, scope }),
    },
    remove: () => host.remove(entry),
    onChange: (listener: () => void) => { listeners.add(listener) },
    observe(target: FsTarget, observation: FsObservation, actor?: object) {
      host.events.emit(scope, 'fs/observed', target, observation, actor)
    },
  }
}

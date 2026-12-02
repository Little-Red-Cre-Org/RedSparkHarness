/** Native SDK test model that reports the selected child route and cwd. */

const provider = { id: 'mock', name: 'SDK test model' }

const resolve = async (provider, id) => ({
  provider, id, name: id, inputModalities: ['text'], reasoning: { efforts: [{ id: 'max', name: 'Maximum' }] },
})

async function* stream(options) {
  const failure = process.env.RSH_TEST_CHILD_FAILURE === '1'
  const routed = options.provider === 'mock' && options.model === 'mock-routed'
  const diagnostic = failure && options.provider === 'mock' && options.model === 'mock-echo'
  if (!(routed && options.reasoningEffort === 'max' && options.maxTokens === 777) && !diagnostic) {
    throw new Error('unexpected child route: ' + JSON.stringify({
      provider: options.provider, model: options.model,
      reasoningEffort: options.reasoningEffort, maxTokens: options.maxTokens,
    }))
  }
  const text = failure ? 'partial child loader answer' : 'child route: mock/mock-routed/max/777; cwd: ' + process.cwd()
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 5 } }
  yield failure
    ? { type: 'finish', reason: { kind: 'error', failure: { code: 'CHILD_TEST_FAILURE', message: 'child loader failure' } } }
    : { type: 'finish', reason: { kind: 'stop' } }
}

export const plugin = {
  apiVersion: 1, name: 'sdk-test-child-model', targets: ['host'], requires: [], provides: ['model', 'modelDirectory'],
  resolve: () => context => {
    context.provide('model', {
      resolveModel: resolve,
      async prepareCall(provider, id) {
        return { model: await resolve(provider, id), supportsOutputTokenLimit: async () => true, stream }
      },
      stream,
    })
    context.provide('modelDirectory', {
      providers: () => [provider],
      resolve,
      catalog: async defaults => ({
        default: defaults, routableProviders: [provider.id], failures: [],
        groups: [{ ...provider, models: ['mock-routed', 'mock-echo'].map(id => ({ id, name: id })) }],
      }),
    })
  },
}

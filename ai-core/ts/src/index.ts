/**
 * One way to talk to language models for every application of the ecosystem.
 *
 * The contract (providers, error codes, secret patterns, routing rules) is data in `contract/`,
 * shared with the Python version; both pass the same conformance cases. No dependencies.
 *
 * Do not edit a vendored copy inside an application: change `ai-core/` and run `tools/sync.mjs`.
 */
export * from './context.ts'
export { AiError, classifyHttp, classifyText, message, type ErrorCode, type Language } from './errors.ts'
export * from './fetch-transport.ts'
export * from './gateway.ts'
export * from './limits.ts'
export * from './network.ts'
export * from './privacy.ts'
export { StreamReader, buildChat, buildCount, buildModels, parseJsonAnswer, parseModels, type HttpRequest } from './protocol.ts'
export * from './registry.ts'
export * from './routing.ts'
export * from './types.ts'

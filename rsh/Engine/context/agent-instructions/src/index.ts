/** Workspace instruction Provider and portable discovery and rendering operations. */
export { NativeAgentInstructions, plugin } from './native.ts'
export type { Config } from './config.ts'
export { discoverBaselineInstructionFiles, loadBaselineInstructions } from './files.ts'
export type { InstructionFile, InstructionOrderingPreferences, LoadedInstructionFile } from './files.ts'
export { renderWorkspaceContext } from './render.ts'
export type { RenderedWorkspaceContext, TruncatedInstruction } from './render.ts'

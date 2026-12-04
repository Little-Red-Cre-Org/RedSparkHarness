/** Workspace types, domain specification, and validation errors. */
export { WorkspaceId } from './workspace-types.ts'
export type { Workspace } from './workspace-types.ts'
export { WorkspaceUnknownSessionError, WorkspaceOrderInvalidError } from './errors.ts'
export { WorkspaceMoveInvalidError } from './entity.ts'
export { workspaceDomainState, workspaceRecord, workspaceDomainSpec } from './spec.ts'
export type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
export { realpathNormalize } from './paths.ts'

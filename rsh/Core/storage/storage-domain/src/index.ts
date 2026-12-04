/** Domain storage schemas, facility, and committed change types. */
export { DomainFacilityCore } from './facility.ts'
export type { DomainFacilityConfiguration, DomainFacilityEffects } from './facility.ts'
export { DomainError } from './error.ts'
export type { DomainErrorCode, DomainErrorOptions, InvalidRecordDetail } from './error.ts'
export { defineDomain, domainTable, descriptorOf } from './spec.ts'
export type { DomainSpec, DomainGlobalSpec, DomainTableSpec, TableKeyOf, TableValueOf, GlobalValueOf } from './spec.ts'
export type { DomainChanged, DomainChangedBase, DomainChangedPut, DomainChangedDeleted } from './event-types.ts'
export type { Domain, DomainGlobal, DomainGlobalHandleOf, KvTable, DomainRuntimeEffects } from './domain.ts'

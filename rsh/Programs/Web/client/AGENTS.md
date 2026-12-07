# AGENTS.md — Web Client

Use the [Web Client architecture](../../../Docs/subsystems/web-client.md), [Slots reference](../../../Docs/subsystems/slots.md), and [Conversation reference](../../../Docs/subsystems/conversation.md) for work in this group and the [Web application](../application). Package names use `@redspark/rsh-client-<name>`.

## Native plugins

- Start with the [workspace package cookbook](../../../Docs/cookbook/adding-a-package.md). Export `plugin` from the Native entry and declare the Client target in `dsh.native`. Declare the Native service edges the installation uses. Register the package’s leaf config with the Client aggregate.
- Resolve services in activation. Tie registrations, subscriptions, and other acquired resources to the installation lifetime. Keep shared runtime values in the package that owns their API. Feature plugins compose UI through slots and share behavior through Native services.
- Keep public exports limited to plugin entries and shared contracts. Tests in the package import implementation directly. Place reusable controls in [ui-primitives](ui-primitives/README.md) when they fit its catalog.

## Slots and state

- A parent entry declares its child slots in its registration. Contribute to slots through `clientSlots`. Use `inject` when the owning declaration can arrive later or be withdrawn. The layout owns the root entry.
- Pass owner data and callbacks explicitly. Use renderer-bound selectors for shared observable state. A source keeps its identity stable and returns the same snapshot until the value changes. Publish updates through the owning source.
- Keep private UI state in the component and shared UI state in its owning store. Keep Session facts, live frames, and Connection state with their data owners. Tool presentation derives from recorded calls, results, and metadata. Preserve the generic display for unknown or malformed tool records.

## Dependency declaration

Follow the [Native package policy](../../../Scripts/shared/native-package-policy.ts) and [dependency verifier](../../../Scripts/verify/verify-package-dependencies.ts). Client-only and type-only dependencies normally belong in `devDependencies`. Published declaration imports and Host runtime imports follow the verifier’s explicit classifications. Include published runtime files and every asset they reference.

The [Client modules reference](../../../Docs/subsystems/client-modules.md) describes how the Host supplies the selected Native entries. The [build-environment guide](../../../Docs/development.md#typescript-project-layout) describes the compiler and artifact order.

## Styling and localization

Follow [Web styling](../../../Docs/web-styling.md). Reuse the shared semantic tokens and CSS Modules. Code comments use English.

Keep product text, accessibility names, placeholders, and tooltips in typed locale dictionaries. Pass localized labels to shared primitives and preserve user, model, wire, and code data verbatim. [The locale verifier](../../../Scripts/verify/verify-client-ui-i18n.ts) enforces ownership.

## Testing and coverage

Select checks through the [testing policy](../../../Docs/testing.md). Component specs assert rendered behavior through realistic props or a fixture runtime. Use the per-spec jsdom pragma when a component needs the DOM.

Use `pnpm run test:gui` for the relevant Client and Host unit tests. For changes to assembled UI behavior, exercise the owning Native Web scenario through the shipped application. Follow the [pre-push skill](../../../../.agents/skills/dsh-pre-push-checks/SKILL.md) when preparing a push.

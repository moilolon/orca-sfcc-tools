// Stand-ins for the `orca` modules, read only by TypeDoc (pages/tsconfig.typedoc.json). The real
// typings are written by `orca plugin types` into .orca/types, which the Pages runner does not
// have. Left unresolved, every type the reference infers from Orca's API would read `any`; here
// each name a module of src/ imports is declared, so the reference shows that name instead. Every
// type is opaque: no member or shape of Orca's own. The state functions (`atom`, `derived`,
// `read`, `set`, `update`) keep the signatures of their public API, which inference needs to name
// what they return. pages/typedoc.json lists this file as external, so its names are shown and
// never linked. A name src/ starts importing that is missing here reads `any` until it is added.

declare module 'orca' {
  export interface OrcaElement {}
  export interface OrcaNode {}
  export interface JsonValue {}
  export interface Atom<T> {}
  export interface ReadonlyAtom<T> {}
  export interface AtomOptions<T> {}
  export interface PanelContext {}
  export interface PluginBridgeApi {}
  export interface IconName {}
  export interface Tone {}
  export interface TableRow {}
  export interface TreeItem {}

  export function atom<T>(initial: T): Atom<T>
  export function atom<T>(key: string, initial: T, options?: AtomOptions<T>): Atom<T>
  export function derived<T>(compute: () => T): ReadonlyAtom<T>
  export function read<T>(atom: ReadonlyAtom<T>): T
  export function set<T>(atom: Atom<T>, value: T): void
  export function update<T>(atom: Atom<T>, updater: (previous: T) => T): void

  export const plugin: PluginBridgeApi
  export const env: { readonly [key: string]: unknown }

  type Component = (props: never) => OrcaNode
  export const Badge: Component
  export const Box: Component
  export const Button: Component
  export const Callout: Component
  export const Checkbox: Component
  export const Code: Component
  export const Collapsible: Component
  export const EmptyState: Component
  export const Field: Component
  export const Heading: Component
  export const IconButton: Component
  export const Input: Component
  export const Link: Component
  export const RelativeTime: Component
  export const Row: Component
  export const Select: Component
  export const Separator: Component
  export const Skeleton: Component
  export const Spinner: Component
  export const Stack: Component
  export const Switch: Component
  export const Table: Component
  export const Text: Component
  export const Tree: Component
}

declare module 'orca/jsx-runtime' {
  import type { OrcaElement, OrcaNode } from 'orca'
  export namespace JSX {
    type Element = OrcaElement
    type ElementType = (props: never) => OrcaNode
    type ElementChildrenAttribute = { children: unknown }
    type IntrinsicElements = {}
  }
  export function jsx(type: unknown, props: object, key?: string | number): OrcaElement
  export function jsxs(type: unknown, props: object, key?: string | number): OrcaElement
  export const Fragment: unique symbol
}

declare module 'orca/worker' {
  interface HostApi<Side> {}
  export interface OrcaWorkerApi {
    readonly host: HostApi<'worker'>
  }
}

declare module 'orca/frame' {
  export interface OrcaFrameApi {}
  export interface EditorSession<T> {}
}

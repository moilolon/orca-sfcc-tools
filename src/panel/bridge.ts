// The panel's bridge to the worker: the one module that takes `plugin` from Orca. Every view
// imports it from here, so every request of a panel answers through `answered` of
// src/core/refusal.ts (a refusal thrown again with its code), whatever form the call takes.
import { plugin as host } from 'orca'
import { bridgedPlugin } from '../core/refusal'

export const plugin = bridgedPlugin(host)

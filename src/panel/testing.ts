// What the views' tests share to find a row of `src/panel/ui.tsx`: a `RichRow` or a `PlainRow`
// draws its title in Orca's list item rather than as its `title`, so a row is found by the words it
// starts with.

import type { TestQuery } from 'orca/testing'

/**
 * The list item of the row whose title is `title`: its words start with the title, then a space
 * (its pills, its subtitle or description) or nothing.
 */
export function row(title: string): TestQuery {
  return { type: 'ListItem', text: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`) }
}

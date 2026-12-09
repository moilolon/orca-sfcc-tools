// ISML's own tags and the attributes each takes, for completion and hover; a custom tag takes the
// attributes its `<ismodule>` declares. The tags are Salesforce's list (`b2c docs read
// b2c-commerce/b2c-isml` and the tag pages it links, a test holds them), each with its page in the
// documentation (`ismlTagLink`), whose text is not copied: each tag's line is the plugin's own
// (`ismlTagDescription` of ../i18n.ts). Pure.

export const ISML_TAG_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  isactivedatacontext: ['category'],
  isactivedatahead: [],
  isanalyticsoff: [],
  isapplepay: ['sku', 'class', 'id'],
  isbreak: [],
  isbuynow: ['payment-request'],
  iscache: ['type', 'hour', 'minute', 'varyby', 'if', 'status'],
  iscomment: [],
  iscomponent: ['pipeline', 'locale', 'encoding'],
  iscontent: ['type', 'encoding', 'compact', 'charset'],
  iscontinue: [],
  iscookie: ['name', 'value', 'comment', 'domain', 'path', 'maxAge', 'version', 'secure'],
  isdecorate: ['template'],
  iselse: [],
  iselseif: ['condition'],
  isif: ['condition'],
  isinclude: ['template', 'url', 'sf-toolkit'],
  isloop: ['items', 'iterator', 'alias', 'var', 'status', 'begin', 'end', 'step'],
  ismodule: ['template', 'name', 'attribute'],
  isnext: [],
  isobject: ['object', 'view'],
  ispayment: ['payment-request'],
  ispaymentmessages: ['payment-request'],
  isprint: ['value', 'encoding', 'timezone', 'padding', 'formatter', 'style'],
  isredirect: ['location', 'permanent'],
  isremove: ['name', 'scope'],
  isreplace: [],
  isscript: [],
  isselect: ['name', 'iterator', 'description', 'value', 'condition', 'encoding'],
  isset: ['name', 'value', 'scope'],
  isslot: ['id', 'context', 'description', 'context-object', 'preview-url'],
  isstatus: ['value']
}

/** The tags whose `template` attribute names a template. */
export const TEMPLATE_ATTRIBUTE_TAGS: ReadonlySet<string> = new Set(['isinclude', 'isdecorate', 'ismodule'])

/** Every ISML tag, sorted. */
export function ismlTags(): string[] {
  return Object.keys(ISML_TAG_ATTRIBUTES).sort()
}

/** Where Salesforce documents ISML's own tags: one page per tag, `b2c-<tag>.html`. */
export const ISML_TAG_PAGES = 'https://developer.salesforce.com/docs/commerce/b2c-commerce/guide/'

/** The documentation page of one of ISML's own tags; null for any other name. */
export function ismlTagLink(name: string): string | null {
  return Object.hasOwn(ISML_TAG_ATTRIBUTES, name) ? `${ISML_TAG_PAGES}b2c-${name}.html` : null
}

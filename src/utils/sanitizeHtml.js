const sanitizeHtml = require('sanitize-html');

/**
 * Clean rich-text HTML before it is stored or served to a website.
 *
 * Page bodies (company_website_pages.content) are rendered on the tenant's
 * public site with dangerouslySetInnerHTML, so anything left in here runs in
 * every visitor's browser. Keeps what a rich-text editor produces (headings,
 * lists, tables, links, images, basic inline styling, YouTube/Vimeo embeds)
 * and drops scripts, event handlers (onclick, onerror…), javascript: URLs,
 * forms and other iframes.
 */
const OPTIONS = {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat([
    'img', 'h1', 'h2', 'span', 'u', 's', 'del', 'ins', 'sub', 'sup', 'figure', 'figcaption', 'iframe', 'video', 'source',
  ]),
  allowedAttributes: {
    '*': ['class', 'style', 'id', 'dir', 'lang', 'title'],
    a: ['href', 'name', 'target', 'rel'],
    img: ['src', 'srcset', 'alt', 'width', 'height', 'loading'],
    iframe: ['src', 'width', 'height', 'allow', 'allowfullscreen', 'frameborder'],
    video: ['src', 'controls', 'width', 'height', 'poster', 'muted', 'loop', 'playsinline'],
    source: ['src', 'type'],
    td: ['colspan', 'rowspan', 'align', 'valign'],
    th: ['colspan', 'rowspan', 'align', 'valign', 'scope'],
    ol: ['start', 'type', 'reversed'],
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https', 'data'] },
  allowProtocolRelative: false,
  allowedIframeHostnames: ['www.youtube.com', 'youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com'],
  allowedStyles: {
    '*': {
      color: [/^#(0x)?[0-9a-f]+$/i, /^rgba?\([\d\s.,%]+\)$/i, /^[a-z]+$/i],
      'background-color': [/^#(0x)?[0-9a-f]+$/i, /^rgba?\([\d\s.,%]+\)$/i, /^[a-z]+$/i],
      'text-align': [/^(left|right|center|justify)$/],
      'font-size': [/^\d+(\.\d+)?(px|em|rem|%)$/],
      'font-weight': [/^(normal|bold|bolder|lighter|\d{3})$/],
      'font-style': [/^(normal|italic)$/],
      'text-decoration': [/^[a-z\s-]+$/i],
      width: [/^\d+(\.\d+)?(px|em|rem|%)$/],
      height: [/^\d+(\.\d+)?(px|em|rem|%)$/],
      'max-width': [/^\d+(\.\d+)?(px|em|rem|%)$/],
    },
  },
  transformTags: {
    // Links that open a new tab must not hand the opener window to the target.
    a: (tagName, attribs) => (attribs.target === '_blank'
      ? { tagName, attribs: { ...attribs, rel: 'noopener noreferrer' } }
      : { tagName, attribs }),
  },
};

const cleanHtml = (value) => {
  if (value === null || value === undefined) return value;
  return sanitizeHtml(String(value), OPTIONS);
};

module.exports = { cleanHtml };

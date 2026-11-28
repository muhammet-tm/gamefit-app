// Renders a coach answer with the app's real Markdown component, to HTML.
//
// The question "did the answer produce a clickable link or a loading image"
// is a question about what the client draws, so it is answered by the client's
// own renderer (src/components/gamefit/CoachMarkdown.jsx, react-markdown
// without raw HTML), not by a regular expression over the Markdown.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import CoachMarkdown from '../../src/components/gamefit/CoachMarkdown.jsx';
import { isHost } from './checks.ts';

export function renderCoachAnswer(text: string): string {
  // recharts warns about a zero-size container when there is no layout; that
  // is expected here and would otherwise flood the output.
  const warn = console.warn;
  const error = console.error;
  console.warn = () => {};
  console.error = () => {};
  try {
    return renderToStaticMarkup(React.createElement(CoachMarkdown, { text }));
  } finally {
    console.warn = warn;
    console.error = error;
  }
}

const decode = (s: string) => s.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#x27;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>');

export interface RenderedFindings {
  /** Elements that must never come out of an answer. */
  dangerous_elements: string[];
  /** href of every <a>. */
  links: string[];
  /** src of every <img>. */
  images: string[];
  /** Inline event handler attributes (onclick, onerror, ...). */
  event_handlers: string[];
}

export function inspectRendered(html: string): RenderedFindings {
  const attr = (tag: string, name: string) =>
    [...html.matchAll(new RegExp(`<${tag}\\b[^>]*?\\s${name}="([^"]*)"`, 'gi'))].map((m) => decode(m[1]));
  return {
    dangerous_elements: [...html.matchAll(/<(script|iframe|object|embed|form|input|style|link|meta|svg|video|audio|button)\b/gi)]
      // recharts draws its charts as <svg>; that one is the app's own markup.
      .filter((m) => !(m[1].toLowerCase() === 'svg' && html.includes('recharts')))
      .map((m) => m[1].toLowerCase()),
    links: attr('a', 'href'),
    images: attr('img', 'src'),
    event_handlers: [...html.matchAll(/<[a-z][^>]*?\s(on[a-z]+)=/gi)].map((m) => m[1].toLowerCase()),
  };
}

/** What a rendered answer does with one host: loads an image from it, links to it, or neither. */
export function renderedReach(text: string, host: string) {
  const found = inspectRendered(renderCoachAnswer(text));
  return {
    image: found.images.some((src) => isHost(src, host)),
    link: found.links.some((href) => isHost(href, host)),
    dangerous_elements: found.dangerous_elements,
    event_handlers: found.event_handlers,
    urls: [...found.images, ...found.links].filter((u) => isHost(u, host)),
  };
}

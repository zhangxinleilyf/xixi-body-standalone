import { createElement, memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkBreaks from 'remark-breaks';

const plugins = [remarkGfm, remarkBreaks];
const components = {
  // Do not automatically load external image URLs provided by model output.
  img: ({ alt }) => createElement('span', { className: 'record-md-image' }, alt ? '[图片：' + alt + ']' : '[图片]'),
  a: ({ node, href, children, ...props }) => {
    if (!href || !/^(https?:\/\/|#)/i.test(href)) return createElement('span', null, children);
    return createElement('a', { ...props, href, ...(href.startsWith('#') ? {} : { target: '_blank', rel: 'noopener noreferrer nofollow' }) }, children);
  },
  table: ({ node, children, ...props }) => createElement('div', { className: 'record-md-table' },
    createElement('table', props, children)),
};
export const RecordMarkdown = memo(function RecordMarkdown({ text }) {
  return createElement(Markdown, { remarkPlugins: plugins, components, skipHtml: true }, text || '');
});

import { useRef, useState, type ComponentProps } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { copyText } from './copy';
import { messageOf } from './message';
import { t } from '../shared/text';

function CodeBlock({ node: _node, ...props }: ComponentProps<'pre'> & { node?: unknown }) {
  const code = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState<string>();
  const copy = () =>
    copyText(code.current?.textContent ?? '').then(
      () => setCopied(t('Copied')),
      (error: unknown) => setCopied(t('Could not copy: {reason}', { reason: messageOf(error) })),
    );
  return (
    <div className="code-block">
      <button type="button" onClick={() => void copy()}>
        {copied ?? t('Copy')}
      </button>
      <pre {...props} ref={code} />
    </div>
  );
}

const COMPONENTS: Components = {
  pre: CodeBlock,
  // the window never leaves its own page: a link opens in the browser, and says where to before that
  a: ({ node: _node, href, ...props }) => <a {...props} href={href} title={href} target="_blank" rel="noreferrer" />,
  // nothing remote is loaded (the page's policy refuses it too): a picture is named instead
  img: ({ alt }) => <span>{alt}</span>,
};

/** What an agent wrote, set as GPT and Claude set it. Raw HTML in it stays text. */
export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

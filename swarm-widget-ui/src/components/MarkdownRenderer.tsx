import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface MarkdownRendererProps {
  content: string;
  className?: string;
}

const CodeBlock: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-zinc-800/90 bg-[#0D0D11]">
      <div className="flex items-center justify-between border-b border-zinc-800/80 bg-[#121217] px-3 py-1.5">
        <span className="font-mono text-[11px] text-zinc-500">{language || 'code'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-400">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-zinc-200">
        <code>{code}</code>
      </pre>
    </div>
  );
};

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={keyIdx++}
          className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[12px] text-zinc-100"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={keyIdx++} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={keyIdx++} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('[')) {
      const linkMatch = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (linkMatch) {
        nodes.push(
          <a
            key={keyIdx++}
            href={linkMatch[2]}
            target="_blank"
            rel="noreferrer"
            className="text-zinc-200 underline decoration-zinc-600 underline-offset-2 hover:text-white hover:decoration-zinc-300"
          >
            {linkMatch[1]}
          </a>
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ content, className = '' }) => {
  const segments: Array<{ type: 'code'; lang: string; body: string } | { type: 'text'; body: string }> = [];
  const fenceRe = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRe.exec(content || '')) !== null) {
    if (match.index > lastIdx) {
      segments.push({ type: 'text', body: content.slice(lastIdx, match.index) });
    }
    segments.push({ type: 'code', lang: match[1] || '', body: match[2].replace(/\n$/, '') });
    lastIdx = fenceRe.lastIndex;
  }
  if (lastIdx < (content || '').length) {
    segments.push({ type: 'text', body: content.slice(lastIdx) });
  }

  const renderTextBlock = (text: string, segIdx: number) => {
    const lines = text.split('\n');
    const blocks: React.ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i++;
        continue;
      }

      // Headings
      const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const cls =
          level === 1
            ? 'mt-4 mb-2 text-base font-semibold text-white'
            : level === 2
            ? 'mt-3.5 mb-1.5 text-[14.5px] font-semibold text-zinc-100'
            : 'mt-3 mb-1 text-[13.5px] font-semibold text-zinc-200';
        blocks.push(
          <div key={`${segIdx}_h_${i}`} className={cls}>
            {renderInline(headingMatch[2])}
          </div>
        );
        i++;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('> ')) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('> ')) {
          quoteLines.push(lines[i].trim().slice(2));
          i++;
        }
        blocks.push(
          <blockquote
            key={`${segIdx}_q_${i}`}
            className="my-2.5 border-l-2 border-zinc-700 pl-3 text-[13.5px] italic text-zinc-400"
          >
            {quoteLines.map((ql, qIdx) => (
              <p key={qIdx} className="leading-relaxed">
                {renderInline(ql)}
              </p>
            ))}
          </blockquote>
        );
        continue;
      }

      // Bullet list
      if (/^[-*•]\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
          i++;
        }
        blocks.push(
          <ul key={`${segIdx}_ul_${i}`} className="my-2 space-y-1 pl-5 list-disc text-zinc-200">
            {items.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                {renderInline(item)}
              </li>
            ))}
          </ul>
        );
        continue;
      }

      // Numbered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const items: string[] = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
          i++;
        }
        blocks.push(
          <ol key={`${segIdx}_ol_${i}`} className="my-2 space-y-1 pl-5 list-decimal text-zinc-200">
            {items.map((item, idx) => (
              <li key={idx} className="leading-relaxed">
                {renderInline(item)}
              </li>
            ))}
          </ol>
        );
        continue;
      }

      // Horizontal rule
      if (/^---+$/.test(trimmed)) {
        blocks.push(<hr key={`${segIdx}_hr_${i}`} className="my-3 border-zinc-800" />);
        i++;
        continue;
      }

      // Paragraph
      const paraLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,3}\s+|> |[-*•]\s+|\d+\.\s+|---+$)/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      blocks.push(
        <p key={`${segIdx}_p_${i}`} className="my-2 leading-[1.65] text-zinc-200">
          {renderInline(paraLines.join('\n'))}
        </p>
      );
    }

    return blocks;
  };

  return (
    <div className={`text-[14px] break-words ${className}`}>
      {segments.map((seg, idx) =>
        seg.type === 'code' ? (
          <CodeBlock key={idx} language={seg.lang} code={seg.body} />
        ) : (
          <React.Fragment key={idx}>{renderTextBlock(seg.body, idx)}</React.Fragment>
        )
      )}
    </div>
  );
};

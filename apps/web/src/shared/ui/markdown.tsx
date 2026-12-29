"use client";

import { useI18n } from "../lib/i18n";

import {
  parseMarkdown,
  type CommentMentionRef,
  type MarkdownInline,
} from "@flowboard/shared";

function Inline({ nodes }: { nodes: MarkdownInline[] }) {
  const { t } = useI18n();
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.type) {
          case "strong":
            return (
              <strong key={index} className="font-bold text-ink">
                <Inline nodes={node.children} />
              </strong>
            );
          case "emphasis":
            return (
              <em key={index}>
                <Inline nodes={node.children} />
              </em>
            );
          case "code":
            return (
              <code
                key={index}
                className="rounded-md bg-muted-surface px-1 py-px font-mono text-[0.85em] text-ink"
              >
                {node.text}
              </code>
            );
          case "link":
            return (
              <a
                key={index}
                href={node.href}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium break-all text-accent-strong underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
              >
                {node.text}
              </a>
            );
          case "mention":
            return (
              <span
                key={index}
                className="-mx-0.5 rounded-md bg-accent-soft px-1 py-px font-semibold text-accent-strong"
                title={`${t("Mentioned")} ${node.displayName}`}
              >
                {node.text}
              </span>
            );
          default:
            return <span key={index}>{node.text}</span>;
        }
      })}
    </>
  );
}

export default function Markdown({
  text,
  mentions = [],
  className = "",
}: {
  text: string;
  mentions?: CommentMentionRef[];
  className?: string;
}) {
  const blocks = parseMarkdown(text, mentions);
  return (
    <div
      className={`space-y-2 text-sm leading-relaxed break-words text-ink-soft ${className}`}
    >
      {blocks.map((block, index) => {
        if (block.type === "heading")
          return block.level === 2 ? (
            <h3
              key={index}
              className="font-display text-base font-bold text-ink"
            >
              <Inline nodes={block.children} />
            </h3>
          ) : (
            <h4 key={index} className="font-display text-sm font-bold text-ink">
              <Inline nodes={block.children} />
            </h4>
          );
        if (block.type === "code")
          return (
            <pre
              key={index}
              className="scrollbar-thin overflow-x-auto rounded-xl bg-muted-surface p-3 font-mono text-xs whitespace-pre-wrap text-ink"
            >
              {block.text}
            </pre>
          );
        if (block.type === "quote")
          return (
            <blockquote
              key={index}
              className="border-l-2 border-accent/50 pl-3 text-muted italic"
            >
              <Inline nodes={block.children} />
            </blockquote>
          );
        if (block.type === "list") {
          const Tag = block.ordered ? "ol" : "ul";
          return (
            <Tag
              key={index}
              className={`${block.ordered ? "list-decimal" : "list-disc"} space-y-1 pl-5`}
            >
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <Inline nodes={item} />
                </li>
              ))}
            </Tag>
          );
        }
        if (block.type === "checklist")
          return (
            <ul key={index} className="space-y-1">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={item.checked}
                    readOnly
                    aria-label={item.checked ? "Done" : "Not done"}
                    className="mt-1 accent-[var(--accent)]"
                  />
                  <span
                    className={item.checked ? "text-muted line-through" : ""}
                  >
                    <Inline nodes={item.children} />
                  </span>
                </li>
              ))}
            </ul>
          );
        return (
          <p key={index} className="whitespace-pre-wrap">
            <Inline nodes={block.children} />
          </p>
        );
      })}
    </div>
  );
}

type MarkdownNode = {
  alt?: string;
  children?: MarkdownNode[];
  ordered?: boolean;
  start?: number | null;
  type: string;
  url?: string;
  value?: string;
};

let markdownParserPromise: Promise<typeof import('chat')> | null = null;
const dynamicImport = new Function('specifier', 'return import(specifier)') as <T>(
  specifier: string,
) => Promise<T>;

function loadMarkdownParser(): Promise<typeof import('chat')> {
  markdownParserPromise ??= dynamicImport<typeof import('chat')>('chat');
  return markdownParserPromise;
}

function renderChildren(node: MarkdownNode): string {
  return (node.children ?? []).map(renderNode).join('');
}

function renderList(node: MarkdownNode, depth = 0): string {
  const indent = '  '.repeat(depth);
  const start = node.start ?? 1;

  return (node.children ?? [])
    .map((item, index) => {
      const prefix = node.ordered ? `${start + index}.` : '-';
      const lines: string[] = [];

      for (const child of item.children ?? []) {
        if (child.type === 'list') {
          lines.push(renderList(child, depth + 1));
          continue;
        }

        const content = renderNode(child).trim();
        if (!content) continue;

        const contentLines = content.split('\n');
        if (lines.length === 0) {
          lines.push(`${indent}${prefix} ${contentLines[0]}`);
          lines.push(...contentLines.slice(1).map((line) => `${indent}  ${line}`));
        } else {
          lines.push(...contentLines.map((line) => `${indent}  ${line}`));
        }
      }

      return lines.join('\n');
    })
    .filter(Boolean)
    .join('\n');
}

function renderTable(node: MarkdownNode): string {
  const rows = (node.children ?? []).map((row) =>
    (row.children ?? []).map((cell) => renderChildren(cell).trim()),
  );
  if (rows.length === 0) return '';

  const columnCount = Math.max(...rows.map((row) => row.length));
  const widths = Array.from({ length: columnCount }, (_, index) =>
    Math.max(...rows.map((row) => (row[index] ?? '').length)),
  );
  const renderRow = (row: string[]) =>
    widths
      .map((width, index) => (row[index] ?? '').padEnd(width))
      .join(' | ')
      .trimEnd();

  return [
    renderRow(rows[0]),
    widths.map((width) => '-'.repeat(width)).join('-|-'),
    ...rows.slice(1).map(renderRow),
  ].join('\n');
}

function renderNode(node: MarkdownNode): string {
  switch (node.type) {
    case 'root':
      return (node.children ?? []).map(renderNode).filter(Boolean).join('\n\n');
    case 'paragraph':
    case 'heading':
    case 'strong':
    case 'emphasis':
    case 'delete':
    case 'blockquote':
    case 'listItem':
      return renderChildren(node);
    case 'text':
    case 'inlineCode':
    case 'code':
    case 'html':
      return node.value ?? '';
    case 'break':
      return '\n';
    case 'link': {
      const label = renderChildren(node).trim();
      const url = node.url ?? '';
      if (url.startsWith('mailto:') && label === url.slice('mailto:'.length)) return label;
      if (url.startsWith('tel:') && label === url.slice('tel:'.length)) return label;
      if (!label || label === url) return url;
      return `${label}: ${url}`;
    }
    case 'image': {
      const alt = node.alt?.trim() ?? '';
      const url = node.url ?? '';
      return alt ? `${alt}: ${url}` : url;
    }
    case 'list':
      return renderList(node);
    case 'table':
      return renderTable(node);
    case 'thematicBreak':
    case 'definition':
      return '';
    default:
      return node.children?.length ? renderChildren(node) : (node.value ?? '');
  }
}

/** Convert agent Markdown into plain text that renders cleanly in Messages. */
export async function formatImessageText(input: string): Promise<string> {
  const { parseMarkdown } = await loadMarkdownParser();
  const ast = parseMarkdown(input) as MarkdownNode;
  return renderNode(ast)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

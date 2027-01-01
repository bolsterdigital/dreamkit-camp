import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const readScript = (file: string) => readFileSync(new URL('./' + file, import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const markdownParser = readFileSync(require.resolve('markdown-it/browser'), 'utf8').replace(
  /\n\/\/# sourceMappingURL=[^\n]*\n?$/,
  '',
);
const header = ['inbox.js', 'kolom.js', 'afbeelding-upload.js'].map(readScript).join('\n');
const editor = [
  header,
  markdownParser,
  ...[
    'mention-keys.js',
    'pagina-references.js',
    'pagina-editor-bron.js',
    'pagina-editor-tekst.js',
    'pagina-editor-opmaak.js',
    'pagina-bewaren.js',
    'pagina-editor.js',
  ].map(readScript),
].join('\n');
const integrity = (script: string) =>
  'sha256-' + createHash('sha256').update(script).digest('base64');
const headerAsset = { src: '/inbox.js', integrity: integrity(header) };
const editorAsset = { src: '/inbox.js?editor=1', integrity: integrity(editor) };

// The existing static script route has a variant for page forms, including forms
// returned after preview and validation. Other pages need only the header script.
export function inboxAsset(path: string) {
  return /^\/(?:p\/[^/]+\/(?:nieuw|voorbeeld)|b\/[^/]+\/(?:bewerken|voorbeeld)|c\/[^/]+(?:\/delen|\/bijlagen)?|w\/[^/]+\/bijlagen)$/.test(
    path,
  )
    ? editorAsset
    : headerAsset;
}

export const inboxScript = (variant?: string) => (variant === '1' ? editor : header);
export const passageScript = [
  'mention-keys.js',
  'passage-venster.js',
  'passages.js',
  'passageconcepten.js',
]
  .map(readScript)
  .join('\n');

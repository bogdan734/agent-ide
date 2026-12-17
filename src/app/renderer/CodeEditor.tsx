import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { yaml } from '@codemirror/lang-yaml';
import { bracketMatching, defaultHighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from '@codemirror/view';
import { useEffect, useRef } from 'react';

const LANGUAGES: Record<string, () => Extension> = {
  js: () => javascript({ jsx: true }),
  jsx: () => javascript({ jsx: true }),
  mjs: () => javascript(),
  cjs: () => javascript(),
  ts: () => javascript({ typescript: true }),
  mts: () => javascript({ typescript: true }),
  cts: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  json: () => json(),
  md: () => markdown(),
  py: () => python(),
  css: () => css(),
  html: () => html(),
  yml: () => yaml(),
  yaml: () => yaml(),
};

// The page's colour variables reach into the editor's shadow root, so it follows the theme.
const theme = (dark: boolean) =>
  EditorView.theme(
    {
      '&': { height: '100%', backgroundColor: 'var(--bg)', color: 'var(--ink)' },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': { fontFamily: 'var(--mono)', fontSize: '12px', lineHeight: '1.55' },
      '.cm-content': { caretColor: 'var(--ink)' },
      '.cm-cursor': { borderLeftColor: 'var(--ink)' },
      '.cm-gutters': { backgroundColor: 'var(--bg)', color: 'var(--muted)', border: 'none' },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--raised) 55%, transparent)' },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
        backgroundColor: 'color-mix(in srgb, var(--accent) 35%, transparent)',
      },
    },
    { dark },
  );

const locked = (readOnly: boolean): Extension => [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];

export function CodeEditor(p: { path: string; text: string; readOnly: boolean; onChange(text: string): void; onCursor?(line: number, text: string): void }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lock = useRef(new Compartment());
  const onChange = useRef(p.onChange);
  onChange.current = p.onChange;
  const onCursor = useRef(p.onCursor);
  onCursor.current = p.onCursor;

  useEffect(() => {
    const element = host.current as HTMLDivElement;
    // In a shadow root CodeMirror adds its styles as constructed stylesheets, which the page's CSP allows; a <style> tag it would not.
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
    const language = LANGUAGES[p.path.slice(p.path.lastIndexOf('.') + 1).toLowerCase()];
    const editor = new EditorView({
      parent: root,
      root,
      state: EditorState.create({
        doc: p.text,
        extensions: [
          // keep CRLF files CRLF: CodeMirror would otherwise save them with bare line feeds
          p.text.includes('\r\n') ? EditorState.lineSeparator.of('\r\n') : [],
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle),
          theme(dark),
          language === undefined ? [] : language(),
          lock.current.of(locked(p.readOnly)),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChange.current(update.state.sliceDoc());
            if (update.selectionSet || update.docChanged) {
              const line = update.state.doc.lineAt(update.state.selection.main.head);
              onCursor.current?.(line.number, line.text);
            }
          }),
        ],
      }),
    });
    view.current = editor;
    return () => editor.destroy();
    // one editor per tab: the text and the lock are pushed into it below
  }, []);

  // A reload, or a change from outside the editor.
  useEffect(() => {
    const editor = view.current;
    if (editor !== null && editor.state.sliceDoc() !== p.text) editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: p.text } });
  }, [p.text]);
  useEffect(() => {
    view.current?.dispatch({ effects: lock.current.reconfigure(locked(p.readOnly)) });
  }, [p.readOnly]);

  return <div className="code-host" ref={host} />;
}

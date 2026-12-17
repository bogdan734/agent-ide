import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';
import type { TerminalScreen } from './useTerminals';

const STYLE_NONCE = 'agent-ide-terminal';

/** The page's document for xterm to make its elements with: its <style> elements carry the one nonce the page's policy lets through. */
function noncedDocument(): Document {
  return new Proxy(document, {
    get(target, property) {
      if (property === 'createElement')
        return (tag: string, options?: ElementCreationOptions) => {
          const element = target.createElement(tag, options);
          if (tag.toLowerCase() === 'style') element.nonce = STYLE_NONCE;
          return element;
        };
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** While `make` runs, each <style> the page itself creates carries the nonce too: xterm makes its scrollbar's there. */
function withNoncedStyles(make: () => void): void {
  const create = document.createElement;
  document.createElement = function (this: Document, tag: string, options?: ElementCreationOptions) {
    const element = Reflect.apply(create, this, [tag, options]) as HTMLElement;
    if (tag.toLowerCase() === 'style') element.nonce = STYLE_NONCE;
    return element;
  } as typeof document.createElement;
  try {
    make();
  } finally {
    document.createElement = create;
  }
}

export function XtermView(p: {
  id: string;
  attach(id: string, screen: TerminalScreen): () => void;
  onInput(id: string, data: string): void;
  onResize(id: string, size: { cols: number; rows: number }): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current as HTMLDivElement;
    const styles = getComputedStyle(document.documentElement);
    const color = (name: string) => styles.getPropertyValue(name).trim() || undefined;
    const terminal = new Terminal({
      documentOverride: noncedDocument(),
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      fontSize: 12,
      cursorBlink: true,
      theme: { background: color('--bg'), foreground: color('--ink'), cursor: color('--ink'), selectionBackground: color('--raised') },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    // Ctrl+` shows and hides the panel: the window gets it, not the shell
    terminal.attachCustomKeyEventHandler((event) => !(event.ctrlKey && event.code === 'Backquote'));
    withNoncedStyles(() => terminal.open(element));
    const detach = p.attach(p.id, { write: (data) => terminal.write(data), focus: () => terminal.focus() });
    terminal.onData((data) => p.onInput(p.id, data));
    const sized = () => {
      fit.fit();
      p.onResize(p.id, { cols: terminal.cols, rows: terminal.rows });
    };
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(sized);
    observer?.observe(element);
    terminal.focus();
    return () => {
      observer?.disconnect();
      detach();
      terminal.dispose();
    };
    // one view per shell
  }, [p.id]);
  return <div className="xterm-host" ref={host} />;
}

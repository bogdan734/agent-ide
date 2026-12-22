// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LaneDetail } from './LaneDetail';
import { lane } from './lane-fixture';
import { StartLane } from './StartLane';

// jsdom's files cannot be read the way a browser's can
File.prototype.arrayBuffer ??= function (this: File) {
  return new Promise<ArrayBuffer>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(this);
  });
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const onMac = () => vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');

function tools() {
  return {
    attach: vi.fn(async (_image: Uint8Array) => '/r/.cockpit/attachments/a.png'),
    screenshot: vi.fn(async (): Promise<string | undefined> => '/r/.cockpit/attachments/s.png'),
    dictate: vi.fn(async () => {}),
  };
}

function Box(p: { api: ReturnType<typeof tools>; onSend(task: string): void }) {
  const [task, setTask] = useState('');
  return <StartLane task={task} onTask={setTask} onSend={p.onSend} agents={['claude']} nextId="lane-1" busy={false} loadChats={async () => []} tools={p.api} onStart={vi.fn()} onPlan={vi.fn()} />;
}

function startLane(api = tools()) {
  const onSend = vi.fn();
  render(<Box api={api} onSend={onSend} />);
  return { api, onSend, box: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Task' }) };
}

const image = () => new File([new Uint8Array([0x89, 0x50])], 'shot.png', { type: 'image/png' });

describe('the task box', () => {
  it('takes a pasted image: it is attached and the task names it', async () => {
    const { api, box } = startLane();
    fireEvent.change(box, { target: { value: 'the button is off' } });
    fireEvent.paste(box, { clipboardData: { files: [image()] } });
    await waitFor(() => expect(box.value).toBe('the button is off\nImage: /r/.cockpit/attachments/a.png\n'));
    expect(api.attach).toHaveBeenCalledExactlyOnceWith(new Uint8Array([0x89, 0x50]));
  });

  it('takes a dropped image, and keeps the window from opening the file', async () => {
    const { box } = startLane();
    const drop = createEvent.drop(box, { dataTransfer: { files: [image()] } });
    fireEvent(box, drop);
    expect(drop.defaultPrevented).toBe(true);
    await waitFor(() => expect(box.value).toContain('Image: /r/.cockpit/attachments/a.png'));
  });

  it('leaves pasted text to the box', () => {
    const { api, box } = startLane();
    const paste = createEvent.paste(box, { clipboardData: { files: [] } });
    fireEvent(box, paste);
    expect(paste.defaultPrevented).toBe(false);
    expect(api.attach).not.toHaveBeenCalled();
  });

  it('says why an image could not be attached', async () => {
    const api = tools();
    api.attach.mockRejectedValueOnce(new Error('an attached image must be at most 10 MB'));
    const { box } = startLane(api);
    fireEvent.paste(box, { clipboardData: { files: [image()] } });
    await screen.findByText('an attached image must be at most 10 MB');
    expect(box.value).toBe('');
  });

  it('on a Mac, takes a screenshot and names it; a cancelled one changes nothing', async () => {
    onMac();
    const { api, box } = startLane();
    fireEvent.click(screen.getByRole('button', { name: 'Add a screenshot' }));
    await waitFor(() => expect(box.value).toBe('Image: /r/.cockpit/attachments/s.png\n'));
    api.screenshot.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Add a screenshot' }));
    await waitFor(() => expect(api.screenshot).toHaveBeenCalledTimes(2));
    expect(box.value).toBe('Image: /r/.cockpit/attachments/s.png\n');
  });

  it('on a Mac, dictates into the box: it gets the cursor first', () => {
    onMac();
    const { api, box } = startLane();
    box.blur();
    api.dictate.mockImplementationOnce(async () => expect(document.activeElement).toBe(box));
    fireEvent.click(screen.getByRole('button', { name: 'Dictate' }));
    expect(api.dictate).toHaveBeenCalledOnce();
  });

  it('elsewhere offers neither, since both are the Mac\'s own', () => {
    startLane();
    expect(screen.queryByRole('button', { name: 'Dictate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add a screenshot' })).toBeNull();
  });
});

describe('the follow-up box', () => {
  it('takes the same: a pasted image is named in the follow-up', async () => {
    const api = tools();
    const onPrompt = vi.fn();
    render(<LaneDetail lane={lane('lane-1', { state: 'review' })} tools={api} onPrompt={onPrompt} onSummarize={async () => ''} onGate={() => {}} onApply={() => {}} onMerge={() => {}} onReject={() => {}} />);
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Follow-up' });
    fireEvent.paste(box, { clipboardData: { files: [image()] } });
    await waitFor(() => expect(box.value).toContain('Image: /r/.cockpit/attachments/a.png'));
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onPrompt).toHaveBeenCalledExactlyOnceWith('Image: /r/.cockpit/attachments/a.png');
  });
});

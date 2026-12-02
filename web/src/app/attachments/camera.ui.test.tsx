import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putEntity } from '../../core/collections.ts';
import { createList, inboxList } from '../../core/lists.ts';
import { createEntity } from '../../core/ops.ts';
import { createTask } from '../../core/tasks.ts';
import type { ListMember } from '../../core/types.ts';
import { FakeShell } from '../../test/fakeShell.ts';
import { mockViewport, renderApp, testStore } from '../../test/renderApp.tsx';
import { setNativeShell } from '../native/shell.ts';
import { forgetCamera } from './useHasCamera.ts';

const SAM = '01JBSAM0000000000000000002';

/** A camera's stream: its one track counts the times it was stopped. */
function fakeStream(deviceId: string) {
  const track = { stop: vi.fn(), getSettings: () => ({ deviceId }) };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } };
}

/**
 * The browser's cameras: `cameras` as listed (no names before permission, as browsers do), and
 * what starting one does (by default a stream from the camera asked for, else the first).
 */
function fakeMedia(cameras: string[], start?: (constraints: MediaStreamConstraints) => unknown) {
  const tracks: ReturnType<typeof fakeStream>['track'][] = [];
  const getUserMedia = vi.fn((constraints: MediaStreamConstraints) => {
    if (start) return Promise.resolve().then(() => start(constraints));
    const video = constraints.video as { deviceId?: { exact: string } };
    const made = fakeStream(video.deviceId?.exact ?? cameras[0] ?? '');
    tracks.push(made.track);
    return Promise.resolve(made.stream);
  });
  const media = {
    enumerateDevices: () =>
      Promise.resolve(
        cameras.map((deviceId) => ({ kind: 'videoinput', deviceId, label: '', groupId: '' })),
      ),
    getUserMedia,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: media, configurable: true });
  return { getUserMedia, tracks };
}

/** jsdom plays no video and draws nothing: a 1280x720 picture, and a canvas that makes a JPEG. */
function fakeVideoAndCanvas() {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(HTMLVideoElement.prototype, 'videoWidth', {
    get: () => 1280,
    configurable: true,
  });
  Object.defineProperty(HTMLVideoElement.prototype, 'videoHeight', {
    get: () => 720,
    configurable: true,
  });
  const drawn: number[][] = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () =>
      ({
        drawImage: (_frame: unknown, _x: number, _y: number, width: number, height: number) =>
          drawn.push([width, height]),
      }) as never,
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
    callback: BlobCallback,
  ) {
    callback(new Blob(['jpeg'], { type: 'image/jpeg' }));
  });
  return { drawn };
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  forgetCamera();
  mockViewport('desktop');
});

afterEach(() => {
  vi.restoreAllMocks();
  setNativeShell(null);
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'videoWidth');
  Reflect.deleteProperty(HTMLVideoElement.prototype, 'videoHeight');
});

async function openTask(title: string) {
  const store = testStore();
  await store.getState().init();
  store
    .getState()
    .apply((ctx, ws) => createTask(ctx, ws, { title, listId: inboxList(ws).id }).workspace);
  await store.getState().flush();
  await renderApp('/inbox', store);
  await userEvent.click(await screen.findByRole('button', { name: `Open ${title}` }));
  const details = await screen.findByRole('region', { name: 'Task details' });
  return { store, details };
}

const attachments = (store: ReturnType<typeof testStore>) =>
  store.getState().workspace!.entities.attachments.map((each) => [each.name, each.mime]);

const PHOTO = /^Photo \d{4}-\d{2}-\d{2} \d{6}\.jpg$/;

describe('the camera button in a browser (Ben, 2026-12-01)', () => {
  it('shows only where a camera is listed', async () => {
    fakeMedia([]);
    const { details } = await openTask('Fix the gate');
    await within(details).findByRole('button', { name: 'Attach files' });
    // Give the listing the time it would take.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(details).queryByRole('button', { name: 'Take a photo' })).toBeNull();
  });

  it('takes a photo in the dialog, stops the camera at the shot, and attaches it', async () => {
    const { getUserMedia, tracks } = fakeMedia(['front']);
    const { drawn } = fakeVideoAndCanvas();
    const { store, details } = await openTask('Fix the gate');
    await userEvent.click(await within(details).findByRole('button', { name: 'Take a photo' }));
    const dialog = await screen.findByRole('dialog', { name: 'Take a photo' });
    // The back camera where there is a choice, and never the microphone.
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    });
    const shutter = within(dialog).getByRole('button', { name: 'Take photo' });
    await waitFor(() => expect(shutter).toBeEnabled());
    // The camera's picture is in the preview (the dialog's content mounts a render late).
    const preview = within(dialog).getByLabelText('Camera preview') as HTMLVideoElement;
    expect(preview.srcObject).toBe(await getUserMedia.mock.results[0]!.value);
    expect(within(dialog).queryByRole('button', { name: 'Switch camera' })).toBeNull();

    await userEvent.click(shutter);
    await within(dialog).findByRole('img', { name: 'The photo' });
    expect(drawn).toEqual([[1280, 720]]);
    expect(tracks[0]!.stop).toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Attach' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await within(details).findByRole('listitem', { name: /^Photo / });
    expect(attachments(store)).toEqual([[expect.stringMatching(PHOTO), 'image/jpeg']]);
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('starts the camera again to retake, and stops it on Escape', async () => {
    const { getUserMedia, tracks } = fakeMedia(['front']);
    fakeVideoAndCanvas();
    const { store, details } = await openTask('Fix the gate');
    await userEvent.click(await within(details).findByRole('button', { name: 'Take a photo' }));
    const dialog = await screen.findByRole('dialog');
    const shutter = within(dialog).getByRole('button', { name: 'Take photo' });
    await waitFor(() => expect(shutter).toBeEnabled());
    await userEvent.click(shutter);
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Retake' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Take photo' })).toBeEnabled(),
    );
    expect(tracks[1]!.stop).not.toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(tracks[1]!.stop).toHaveBeenCalled();
    expect(attachments(store)).toEqual([]);
  });

  it('switches between cameras where there is more than one', async () => {
    const { getUserMedia, tracks } = fakeMedia(['front', 'back']);
    fakeVideoAndCanvas();
    const { details } = await openTask('Fix the gate');
    await userEvent.click(await within(details).findByRole('button', { name: 'Take a photo' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Switch camera' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect(getUserMedia.mock.calls[1]![0]).toMatchObject({
      video: { deviceId: { exact: 'back' } },
    });
    expect(tracks[0]!.stop).toHaveBeenCalled();
  });

  it('stops the camera when the shot can’t be made (Security, N2)', async () => {
    const { tracks } = fakeMedia(['front']);
    fakeVideoAndCanvas();
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      callback: BlobCallback,
    ) {
      callback(null);
    });
    const { details } = await openTask('Fix the gate');
    await userEvent.click(await within(details).findByRole('button', { name: 'Take a photo' }));
    const dialog = await screen.findByRole('dialog');
    const shutter = within(dialog).getByRole('button', { name: 'Take photo' });
    await waitFor(() => expect(shutter).toBeEnabled());
    await userEvent.click(shutter);
    await within(dialog).findByText(/The camera couldn't start/);
    await waitFor(() => expect(tracks[0]!.stop).toHaveBeenCalled());
  });

  it('says in one line when the camera is refused, and offers no shutter', async () => {
    fakeMedia(['front'], () => {
      throw new DOMException('Permission denied', 'NotAllowedError');
    });
    const { details } = await openTask('Fix the gate');
    await userEvent.click(await within(details).findByRole('button', { name: 'Take a photo' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText(/Camera access was refused/);
    expect(within(dialog).queryByRole('button', { name: 'Take photo' })).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows no camera button on a task I can only view', async () => {
    fakeMedia(['front']);
    const store = testStore();
    await store.getState().init();
    let listId = '';
    store.getState().apply((ctx, ws) => {
      const created = createList(ctx, ws, { name: 'Garden', color: '#CFE3A3' });
      const list = { ...created.list, createdBy: SAM, visibility: 'shared' as const };
      listId = list.id;
      const task = createTask(ctx, putEntity(created.workspace, 'lists', list), {
        title: 'Fix fence',
        listId,
      });
      const member = createEntity<ListMember>(ctx, {
        listId,
        principal: `user:${ctx.userId}`,
        role: 'viewer',
      });
      return putEntity(task.workspace, 'listMembers', member);
    });
    await store.getState().flush();
    await renderApp(`/lists/${listId}`, store);
    await userEvent.click(await screen.findByRole('button', { name: 'Open Fix fence' }));
    const details = await screen.findByRole('region', { name: 'Task details' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(details).queryByRole('button', { name: 'Take a photo' })).toBeNull();
  });
});

describe('the camera button in the Android app (Ben, 2026-12-01)', () => {
  it('opens the phone’s camera app and attaches its photo, re-encoded', async () => {
    const getUserMedia = fakeMedia(['front']).getUserMedia;
    fakeVideoAndCanvas();
    const close = vi.fn();
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.resolve({ width: 4032, height: 3024, close })),
    );
    const shell = new FakeShell(19);
    setNativeShell(shell);
    const { store, details } = await openTask('Fix the gate');
    const button = await within(details).findByRole('button', { name: 'Take a photo' });
    const input = document.querySelector<HTMLInputElement>('[data-testid="camera-input"]')!;
    // The WebView's file chooser hands this to the camera app (no permission of the app's own).
    expect(input).toHaveAttribute('accept', 'image/*');
    expect(input).toHaveAttribute('capture', 'environment');
    const chooser = vi.spyOn(input, 'click').mockImplementation(() => undefined);
    await userEvent.click(button);
    expect(chooser).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();

    const taken = new File(['exif and pixels'], 'JPEG_20261201_090503_1.jpg', {
      type: 'image/jpeg',
    });
    fireEvent.change(input, { target: { files: [taken] } });
    await within(details).findByRole('listitem', { name: /^Photo .*, 4 B$/ });
    expect(attachments(store)).toEqual([[expect.stringMatching(PHOTO), 'image/jpeg']]);
    expect(close).toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
    // Re-encoded, so the camera app's original (perhaps with where it was taken) goes at once.
    await waitFor(() => expect(shell.capturesDiscarded).toBe(1));
  });

  it('attaches nothing it can’t read, and says so', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(() => Promise.reject(new Error('not an image'))),
    );
    // An older shell (api 18) has no discardCaptures: nothing is asked of it.
    const shell = new FakeShell(18);
    setNativeShell(shell);
    const { store, details } = await openTask('Fix the gate');
    await within(details).findByRole('button', { name: 'Take a photo' });
    const input = document.querySelector<HTMLInputElement>('[data-testid="camera-input"]')!;
    fireEvent.change(input, {
      target: { files: [new File(['?'], 'JPEG_1.jpg', { type: 'image/jpeg' })] },
    });
    await within(details).findByText("The photo couldn't be read, so it wasn't attached.");
    expect(attachments(store)).toEqual([]);
    expect(shell.capturesDiscarded).toBe(0);
  });

  it('shows no camera button on a phone without a camera', async () => {
    const shell = new FakeShell(18);
    shell.camera = false;
    setNativeShell(shell);
    const { details } = await openTask('Fix the gate');
    await within(details).findByRole('button', { name: 'Attach files' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(details).queryByRole('button', { name: 'Take a photo' })).toBeNull();
  });
});

describe('on a phone, the paperclip holds the camera (Manager, 2026-12-02)', () => {
  it('opens a quick pick, Take a photo or Choose files, with no camera button of its own', async () => {
    fakeMedia(['back']);
    fakeVideoAndCanvas();
    mockViewport('phone');
    const { details } = await openTask('Fix the gate');
    const clip = await within(details).findByRole('button', { name: 'Attach files' });
    await waitFor(() => expect(clip).toHaveAttribute('aria-haspopup', 'menu'));
    expect(within(details).queryByRole('button', { name: 'Take a photo' })).toBeNull();
    const picker = vi
      .spyOn(document.querySelector<HTMLInputElement>('[data-testid="attach-input"]')!, 'click')
      .mockImplementation(() => undefined);

    await userEvent.click(clip);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Choose files' }));
    expect(picker).toHaveBeenCalledOnce();

    await userEvent.click(clip);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Take a photo' }));
    await screen.findByRole('dialog', { name: 'Take a photo' });
  });

  it('opens the file picker straight away where there is no camera', async () => {
    fakeMedia([]);
    mockViewport('phone');
    const { details } = await openTask('Fix the gate');
    const clip = await within(details).findByRole('button', { name: 'Attach files' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const picker = vi
      .spyOn(document.querySelector<HTMLInputElement>('[data-testid="attach-input"]')!, 'click')
      .mockImplementation(() => undefined);
    await userEvent.click(clip);
    expect(picker).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(clip).not.toHaveAttribute('aria-haspopup');
  });

  it('opens the phone’s camera app from the quick pick in the Android app', async () => {
    mockViewport('phone');
    setNativeShell(new FakeShell(19));
    const { details } = await openTask('Fix the gate');
    const clip = await within(details).findByRole('button', { name: 'Attach files' });
    await waitFor(() => expect(clip).toHaveAttribute('aria-haspopup', 'menu'));
    const chooser = vi
      .spyOn(document.querySelector<HTMLInputElement>('[data-testid="camera-input"]')!, 'click')
      .mockImplementation(() => undefined);
    await userEvent.click(clip);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Take a photo' }));
    expect(chooser).toHaveBeenCalledOnce();
    // On a phone the details are a dialog of their own: no camera dialog besides.
    expect(screen.queryByRole('dialog', { name: 'Take a photo' })).toBeNull();
  });
});

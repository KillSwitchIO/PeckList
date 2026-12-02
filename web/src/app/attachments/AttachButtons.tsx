import AttachFileRounded from '@mui/icons-material/AttachFileRounded';
import PhotoCameraOutlined from '@mui/icons-material/PhotoCameraOutlined';
import { IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip } from '@mui/material';
import { useRef, useState } from 'react';
import { t } from '../i18n/i18n.ts';
import { useShellInfo } from '../native/shell.ts';
import { CameraDialog } from './CameraDialog.tsx';
import { photoFromFile } from './photo.ts';
import { useHasCamera } from './useHasCamera.ts';

/** The shell api that deletes the camera app's originals (Security, M1). */
export const CAPTURES_API = 19;

/**
 * Adding files to a task from its details bar: the paperclip, and taking a photo with the camera
 * (Ben, 2026-12-01) where the device has one.
 *
 * - **Desktop:** a camera button left of the paperclip. Showing once a camera is found moves
 *   nothing else, because the bar's spacer takes it.
 * - **Phone:** the bar has no room for another button without cutting off the date (Dev 1:
 *   "Tomorrow 9:00 AM - 11:00 AM" at 375 px), so the paperclip opens a quick pick, Take a photo
 *   or Choose files (Manager, 2026-12-02). With no camera it opens the file picker straight away.
 *
 * In the Android app, the phone's own camera app opens, on the back camera: the WebView's file
 * chooser runs it, so the app needs no camera permission and asks for none (mobile: Captures). In
 * a browser, a dialog shows the camera's live picture (CameraDialog). Either way the photo is
 * re-encoded (photo.ts: no location, at most 2560 px) and attached as a file is.
 */
export function AttachButtons({
  phone,
  onPick,
  add,
  onProblem,
}: {
  phone: boolean;
  /** Opens the file picker (useAttachFiles). */
  onPick: () => void;
  add: (files: File[]) => Promise<void>;
  onProblem: (message: string) => void;
}) {
  const hasCamera = useHasCamera();
  const { shell, info } = useShellInfo();
  const native = shell !== null;
  const input = useRef<HTMLInputElement | null>(null);
  const [dialog, setDialog] = useState(false);
  const [menu, setMenu] = useState<HTMLElement | null>(null);

  const takePhoto = () => (native ? input.current?.click() : setDialog(true));
  const choose = (action: () => void) => {
    setMenu(null);
    action();
  };

  return (
    <>
      {hasCamera && !phone && (
        <Tooltip title={t('camera.take')}>
          <IconButton aria-label={t('camera.take')} onClick={takePhoto}>
            <PhotoCameraOutlined fontSize="small" />
          </IconButton>
        </Tooltip>
      )}
      <Tooltip title={t('files.attach')}>
        <IconButton
          aria-label={t('files.attach')}
          {...(phone && hasCamera ? { 'aria-haspopup': 'menu' as const } : {})}
          onClick={(event) => (phone && hasCamera ? setMenu(event.currentTarget) : onPick())}
        >
          <AttachFileRounded fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={menu} open={menu !== null} onClose={() => setMenu(null)}>
        <MenuItem onClick={() => choose(takePhoto)}>
          <ListItemIcon>
            <PhotoCameraOutlined fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('camera.take')}</ListItemText>
        </MenuItem>
        <MenuItem onClick={() => choose(onPick)}>
          <ListItemIcon>
            <AttachFileRounded fontSize="small" />
          </ListItemIcon>
          <ListItemText>{t('files.choose')}</ListItemText>
        </MenuItem>
      </Menu>
      {native && hasCamera && (
        <input
          ref={input}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          aria-hidden
          tabIndex={-1}
          data-testid="camera-input"
          onChange={(event) => {
            const taken = event.target.files?.[0];
            event.target.value = '';
            if (!taken) return;
            void photoFromFile(taken, new Date())
              .then(
                (photo) => add([photo]),
                () => onProblem(t('camera.unreadable')),
              )
              // Read, or never to be: the camera app's original (perhaps with the place it was
              // taken) goes now, not when the app next leaves the screen.
              .finally(() => {
                if (shell?.discardCaptures && (info?.api ?? 0) >= CAPTURES_API) {
                  shell.discardCaptures().catch(() => undefined);
                }
              });
          }}
        />
      )}
      {dialog && (
        <CameraDialog
          onClose={() => setDialog(false)}
          onPhoto={(photo) => {
            setDialog(false);
            void add([photo]);
          }}
        />
      )}
    </>
  );
}

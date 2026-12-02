import CameraswitchOutlined from '@mui/icons-material/CameraswitchOutlined';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Tooltip,
} from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n/i18n.ts';
import { encodePhoto } from './photo.ts';

/** What a refused or failed start says: one short line, no nagging. */
function problemOf(error: unknown): string {
  const name = error instanceof DOMException || error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return t('camera.refused');
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return t('camera.none');
  return t('camera.failed');
}

const stopAll = (stream: MediaStream | null) =>
  stream?.getTracks().forEach((track) => track.stop());

/**
 * Taking a photo in a browser (the desktop, the web): the camera's live picture, a shutter, then
 * Retake or Attach. The camera runs only while its picture shows: it stops at the shot, on close
 * and when the dialog goes, so the camera's light goes off with it. With more than one camera, a
 * button switches between them. Escape closes it, as any dialog.
 */
export function CameraDialog({
  onClose,
  onPhoto,
}: {
  onClose: () => void;
  onPhoto: (photo: File) => void;
}) {
  // The preview, by callback: the dialog's content mounts a render after the dialog, so a ref
  // object would still be empty when the camera starts.
  const [element, setElement] = useState<HTMLVideoElement | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const [cameras, setCameras] = useState<string[]>([]);
  // The camera asked for (null: the default, facing away where there is a choice), and the one on.
  const [camera, setCamera] = useState<string | null>(null);
  const running = useRef<string | null>(null);
  const [live, setLive] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [shot, setShot] = useState<{ photo: File; url: string } | null>(null);
  const reviewing = shot !== null;

  // The camera, on while no shot is being looked at.
  useEffect(() => {
    if (reviewing || !element) return;
    let current = true;
    const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: camera
          ? { deviceId: { exact: camera }, ...size }
          : { facingMode: { ideal: 'environment' }, ...size },
      })
      .then(async (started) => {
        if (!current) {
          stopAll(started);
          return;
        }
        stream.current = started;
        element.srcObject = started;
        await element.play().catch(() => undefined);
        if (!current) return;
        setLive(true);
        // Named now that the camera is allowed; which one runs is the switch's starting point.
        const listed = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        if (!current) return;
        setCameras(
          listed.filter((device) => device.kind === 'videoinput').map((device) => device.deviceId),
        );
        running.current = started.getVideoTracks()[0]?.getSettings().deviceId ?? camera;
      })
      .catch((error: unknown) => {
        if (current) setProblem(problemOf(error));
      });
    return () => {
      current = false;
      stopAll(stream.current);
      stream.current = null;
      element.srcObject = null;
    };
  }, [element, camera, reviewing]);

  // The shot's preview URL, let go when it is retaken or the dialog closes.
  useEffect(() => {
    if (!shot) return;
    return () => URL.revokeObjectURL(shot.url);
  }, [shot]);

  const take = () => {
    if (!element || element.videoWidth === 0) return;
    // Drawn at once: setting the shot then stops the camera.
    void encodePhoto(element, element.videoWidth, element.videoHeight, new Date()).then(
      (photo) => setShot({ photo, url: URL.createObjectURL(photo) }),
      () => setProblem(t('camera.failed')),
    );
  };

  const switchCamera = () => {
    const at = cameras.indexOf(running.current ?? '');
    setLive(false);
    setCamera(cameras[(at + 1) % cameras.length] ?? null);
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby="camera-title">
      <DialogTitle id="camera-title">{t('camera.take')}</DialogTitle>
      <DialogContent sx={{ px: { xs: 1.5, sm: 3 } }}>
        {problem ? (
          <Alert severity="info" variant="outlined">
            {problem}
          </Alert>
        ) : (
          <Box
            sx={{
              position: 'relative',
              aspectRatio: '4 / 3',
              maxHeight: '60dvh',
              mx: 'auto',
              borderRadius: 1.5,
              overflow: 'hidden',
              bgcolor: 'common.black',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Box
              component="video"
              ref={setElement}
              muted
              playsInline
              aria-label={t('camera.preview')}
              sx={{
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                display: reviewing ? 'none' : 'block',
              }}
            />
            {shot && (
              <Box
                component="img"
                src={shot.url}
                alt={t('camera.shot')}
                sx={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
              />
            )}
            {!live && !reviewing && (
              <CircularProgress
                aria-label={t('camera.starting')}
                sx={{ position: 'absolute', color: 'common.white' }}
              />
            )}
            {live && !reviewing && cameras.length > 1 && (
              <Tooltip title={t('camera.switch')}>
                <IconButton
                  aria-label={t('camera.switch')}
                  onClick={switchCamera}
                  sx={{
                    position: 'absolute',
                    top: 8,
                    right: 8,
                    color: 'common.white',
                    bgcolor: 'rgba(0, 0, 0, 0.4)',
                    '&:hover': { bgcolor: 'rgba(0, 0, 0, 0.6)' },
                  }}
                >
                  <CameraswitchOutlined fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Box>
        )}
      </DialogContent>
      <DialogActions>
        {shot ? (
          <>
            <Button
              onClick={() => {
                setLive(false);
                setShot(null);
              }}
            >
              {t('camera.retake')}
            </Button>
            <Button variant="contained" onClick={() => onPhoto(shot.photo)}>
              {t('camera.attach')}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            {!problem && (
              <Button variant="contained" disabled={!live} onClick={take}>
                {t('camera.shutter')}
              </Button>
            )}
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

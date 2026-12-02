import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import { Badge, Box, IconButton, Tooltip } from '@mui/material';
import { t } from '../i18n/i18n.ts';
import { CloseIcon } from '../icons/icons.tsx';
import type { PendingFile } from './usePendingFiles.ts';

/**
 * The files a quick add will attach (usePendingFiles), as one small tile beside the words: the
 * first one's thumbnail (or a file icon), a count when there are more, and an x that lets them
 * all go. The size of the bar's own buttons, so nothing moves when it comes or goes.
 */
export function PendingFilesTile({
  files,
  onDrop,
}: {
  files: readonly PendingFile[];
  onDrop: () => void;
}) {
  const [first] = files;
  if (!first) return null;
  const names = files.map((file) => file.name).join(', ');
  return (
    <Box
      role="group"
      aria-label={t('quickAdd.pendingFiles', { count: files.length, names })}
      sx={{ position: 'relative', flexShrink: 0, width: 26, height: 26, my: -0.25 }}
    >
      <Tooltip title={names}>
        <Badge
          badgeContent={files.length > 1 ? files.length : 0}
          color="primary"
          overlap="rectangular"
          anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
          sx={{ '& .MuiBadge-badge': { minWidth: 14, height: 14, fontSize: 10, px: 0.25 } }}
        >
          <Box
            aria-hidden
            sx={{
              width: 26,
              height: 26,
              borderRadius: 1,
              overflow: 'hidden',
              border: 1,
              borderColor: 'divider',
              bgcolor: 'background.paper',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {first.thumbnail ? (
              <Box
                component="img"
                src={first.thumbnail}
                alt=""
                sx={{ width: 1, height: 1, objectFit: 'cover', display: 'block' }}
              />
            ) : (
              <InsertDriveFileOutlined sx={{ fontSize: 16, color: 'text.secondary' }} />
            )}
          </Box>
        </Badge>
      </Tooltip>
      <IconButton
        size="small"
        aria-label={t('quickAdd.dropFiles', { count: files.length })}
        onClick={onDrop}
        sx={{
          position: 'absolute',
          top: -7,
          right: -7,
          p: 0.125,
          bgcolor: 'background.paper',
          border: 1,
          borderColor: 'divider',
          '&:hover': { bgcolor: 'background.paper' },
          // A thumb-sized target (QA: 14 px was small) that moves nothing: an invisible area
          // around the small x, out over the tile and down, never past the bar's next button.
          '&::after': {
            content: '""',
            position: 'absolute',
            top: -4,
            right: 0,
            bottom: -10,
            left: -12,
          },
        }}
      >
        <CloseIcon sx={{ fontSize: 10 }} />
      </IconButton>
    </Box>
  );
}

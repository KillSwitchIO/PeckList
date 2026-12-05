import { Box, Paper, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { useDropStartSnapshot } from '../startup/useDropStartSnapshot.ts';

/**
 * A page that is one card in the middle: signing in, making an account, connecting to a server.
 * `footer` goes under the card (the privacy policy link on the sign-in pages). The last-seen start
 * screen (startSnapshot.ts) goes when one shows: the join question, a crash, a part that did not load.
 */
export function CenteredCard({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useDropStartSnapshot();
  return (
    <Box
      component="main"
      sx={{
        display: 'grid',
        placeItems: 'center',
        minHeight: '100dvh',
        px: 2,
        pt: 'env(safe-area-inset-top)',
        pb: 'env(safe-area-inset-bottom)',
        bgcolor: 'background.default',
      }}
    >
      <Box sx={{ width: '100%', maxWidth: 380 }}>
        <Paper variant="outlined" sx={{ p: { xs: 3, sm: 4 }, borderRadius: 3 }}>
          <Typography variant="h1" sx={{ fontSize: '1.375rem', mb: 0.5 }}>
            {title}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>
            {subtitle}
          </Typography>
          {children}
        </Paper>
        {footer && <Box sx={{ mt: 1.5, textAlign: 'center' }}>{footer}</Box>}
      </Box>
    </Box>
  );
}

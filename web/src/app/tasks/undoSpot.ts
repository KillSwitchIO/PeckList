import { BOTTOM_TABS_HEIGHT } from '../theme/theme.ts';

/**
 * Where Undo shows (R-FB-68), and Cancel while a task is dragged, so it is found in the same place.
 * Phones: bottom left, above the bottom tabs and clear of the + button on the right. Bigger
 * screens: bottom right, above the + button.
 */
export const UNDO_SPOT = {
  left: { xs: 16, sm: 'auto' },
  right: { xs: 'auto', sm: 24 },
  bottom: { xs: 16 + BOTTOM_TABS_HEIGHT + 72, sm: 24 + 72 },
} as const;
